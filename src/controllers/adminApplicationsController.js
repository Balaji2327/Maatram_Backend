const { supabaseAdmin } = require("../config/supabase");
const { AdminService } = require("../services/adminService");
const { mapDbToFormData } = require("./applicationController");
const { ApplicationModel, admissionStatus, familyAnnualIncome } = require("../models/Application");
const { StorageService } = require("../services/storageService");
const { EmailService } = require("../services/emailService");
const { GoogleMeetService } = require("../services/googleMeetService");
const { scoreApplication, resolveEffectiveCutoff } = require("../services/applicationScoringService");

// Use the applicant portal's saved-field mapping for both administrative and assigned reviews.
function applicationReview(row) {
  const form = mapDbToFormData(row);
  if (form.sameAsPermanent && form.permanentAddress) form.currentAddress = form.permanentAddress;
  const section = (title, labels) => ({
    title, fields: Object.entries(labels).map(([key, label]) => [label, form[key] ?? null]),
  });
  const siblings = form.siblings;
  const familyMembers = section("Siblings", { siblingCount: "Number of siblings", siblingsStudyingCount: "Currently studying" });
  if (Array.isArray(siblings) && siblings.length) {
    familyMembers.table = {
      headings: ["Name", "Relationship", "Age", "Education or occupation", "Institution"],
      rows: siblings.filter(Boolean).map(s => [s.name, s.relationship, s.age, s.education || s.occupation, s.institution])
    };
  } else if (typeof siblings === "string") familyMembers.fields.push(["Details", siblings]);

  function schooling(grade, title) {
    const subjects = form[grade + "Subjects"];
    const rows = (Array.isArray(subjects) ? subjects : []).filter(Boolean).map(s =>
      [s.subjectName || s.name || s.subject, s.marksObtained ?? s.marks, s.maxMarks ?? s.max_marks]);
    const savedMax = row[grade + "_max_marks"];
    const sum = index => rows.length && rows.every(r => r[index] != null && String(r[index]).trim() !== "" && Number.isFinite(Number(r[index])))
      ? rows.reduce((total, r) => total + Number(r[index]), 0) : null;
    const max = savedMax ?? sum(2);
    const total = form[grade + "TotalMarks"] || sum(1);
    const percentage = form[grade + "Percentage"] || (total != null && max > 0 ? (100 * Number(total) / max).toFixed(2) : null);
    const fields = [["School", form[grade + "School"]], ["Board", form[grade + "Board"]], ["Passing year", form[grade + "Year"]],
    ["School address", form[grade + "SchoolAddress"]]];
    if (grade !== "tenth") fields.push(["Group / stream", form[grade + "Stream"]]);
    fields.push(["Marks obtained", total], ["Maximum marks", max], ["Percentage", percentage]);
    return { title, fields, table: { headings: ["Subject", "Marks obtained", "Maximum marks"], rows } };
  }

  return [
    section("Personal details", {
      applicationNumber: "Application number", fullName: "Full name", dob: "Date of birth", gender: "Gender",
      bloodGroup: "Blood group", mobileNumber: "Mobile", whatsappNumber: "WhatsApp", altMobileNumber: "Alternate mobile",
      email: "Email", aadhaarNumber: "Aadhaar number", community: "Community", nationality: "Nationality"
    }),
    section("Family details", {
      fatherName: "Father's name", fatherOccupation: "Father's occupation", fatherEmploymentStatus: "Father's employment status",
      fatherAnnualIncome: "Father's annual income", motherName: "Mother's name", motherOccupation: "Mother's occupation",
      motherEmploymentStatus: "Mother's employment status", motherAnnualIncome: "Mother's annual income", guardianName: "Guardian's name",
      guardianRelation: "Guardian's relationship", guardianOccupation: "Guardian's occupation", guardianAnnualIncome: "Guardian's annual income",
      familyMembersCount: "Family members", familyType: "Family type", familySituation: "Family situation", annualIncome: "Annual family income"
    }),
    familyMembers,
    section("Address and residence", {
      permanentAddress: "Permanent address", sameAsPermanent: "Current address same as permanent",
      currentAddress: "Current address", villageTown: "Village or town", district: "District", state: "State", pincode: "PIN code",
      residenceType: "Residence type", rentAmount: "Rent", collegeDistance: "Distance to college"
    }),
    schooling("tenth", "Class 10 marks"), schooling("eleventh", "Class 11 marks"), schooling("twelfth", "Class 12 marks"),
    section("Higher education preferences", {
      mediumOfInstruction: "Medium of instruction",
      engineeringCutoff: "Engineering cutoff", paramedicalCutoff: "Paramedical cutoff", firstGraduate: "First-generation graduate",
      sevenPointFiveEligible: "7.5% Eligibility Criteria",
      preferredDegree: "Preferred degree", preferredBranch: "First course preference", secondBranch: "Second course preference",
      preferredCollegeLocation: "Preferred college or location", hostelRequired: "Hostel required", careerGoal: "Career goal",
      declarationAgreed: "Applicant declaration agreed"
    }),
  ];
}

const photoSlots = ["front_view_home", "inside_home", "furniture", "with_student", "backward"];

function storedPhotos(app, remarks) {
  const nested = remarks.physical_verification_photos || remarks.photos || app.physical_verification_photos || app.photos || {};
  return Object.fromEntries(photoSlots.map(slot => {
    const alias = slot.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    return [slot, remarks[slot] || remarks[alias] || nested[slot] || nested[alias] || app[slot] || app[alias] || ""];
  }));
}

function photoKey(value) {
  if (typeof value !== "string") return "";
  const match = value.match(/(?:^|\/admin\/media\/|\.amazonaws\.com\/)(physical_verification\/[\w.-]+)$/);
  return match?.[1] || "";
}

function displayPhotos(photos) {
  return Object.fromEntries(photoSlots.map(slot => {
    const value = photos[slot];
    return [slot, value.startsWith("data:image/") ? value : StorageService.getMediaUrl(photoKey(value) || value)];
  }));
}

async function autoAdvanceExpiredOrientations() {
  try {
    const scheduled = await ApplicationModel.getAll({ status: "orientation_scheduled" });
    if (!Array.isArray(scheduled) || scheduled.length === 0) return 0;

    const nowMs = Date.now();
    let advancedCount = 0;

    for (const app of scheduled) {
      let remarks = app.additional_remarks || {};
      if (typeof remarks === "string") {
        try { remarks = JSON.parse(remarks); } catch { remarks = { customRemarks: remarks }; }
      }
      const endAtStr = remarks.orientation_end_at || app.orientation_end_at;
      const endMs = endAtStr ? Date.parse(endAtStr) : NaN;
      if (!Number.isFinite(endMs) || nowMs < endMs) continue;

      let meetLink = remarks.video_interview_link || remarks.google_meet_link || "";
      let meetTime = remarks.video_interview_time || "";
      let meetEventId = remarks.video_interview_event_id || "";
      if (!meetLink) {
        try {
          const meetingResult = await GoogleMeetService.createMeeting({
            studentName: app.full_name || "Applicant",
            studentEmail: app.email || "",
            applicationNumber: app.application_number || "MF-2025-APP",
          });
          meetLink = meetingResult?.meetLink || meetingResult?.hangoutLink || "";
          meetTime = meetingResult?.startTime || "";
          meetEventId = meetingResult?.eventId || "";
        } catch { }
      }

      const updatedRemarks = {
        ...remarks,
        orientation_completed_at: new Date(nowMs).toISOString(),
        ...(meetLink ? { video_interview_link: meetLink, google_meet_link: meetLink } : {}),
        ...(meetTime ? { video_interview_time: meetTime } : {}),
        ...(meetEventId ? { video_interview_event_id: meetEventId } : {}),
      };

      const updated = await ApplicationModel.update(
        app.id,
        {
          status: "video_interview_in_progress",
          current_stage: "Phase 3: Video Call Interview",
          stage_status: "Ready for Panel Assignment",
          additional_remarks: updatedRemarks,
        },
        app.updated_at
      );
      if (updated) advancedCount++;
    }

    return advancedCount;
  } catch (err) {
    const msg = String(err?.message || "");
    if (msg.includes("hibernation-pool") || msg.includes("526: Invalid SSL certificate")) {
      console.warn("autoAdvanceExpiredOrientations: Supabase project is paused/hibernating (Cloudflare 526). Restore it in the Supabase dashboard.");
    } else if (msg.trim().startsWith("<!DOCTYPE") || msg.trim().startsWith("<html")) {
      console.warn("autoAdvanceExpiredOrientations: Received HTML error page from Supabase (service temporarily unavailable).");
    } else {
      console.warn("autoAdvanceExpiredOrientations error:", msg);
    }
    return 0;
  }
}

/**
 * @controller  getAllApplications
 * @route       GET /admin/applications
 * @desc        Fetch all submitted and draft applications with statistics
 */
async function getAllApplications(req, res) {
  try {
    await autoAdvanceExpiredOrientations();
    const { status, search, district } = req.query;

    const rawApplications = await ApplicationModel.getAll({ status, district });

    // Only include incoming new applicants who have actually filled/submitted their application form.
    // Exclude:
    // 1. Enrolled students / alumni
    // 2. Fresh signups who only have an empty registration placeholder (status is draft without submitted form details)
    const applications = (rawApplications || []).filter((app) => {
      const isExistingStudentOrAlumni =
        app.application_number?.startsWith("MF-SCH-") ||
        app.application_number?.startsWith("MF-ALUM-") ||
        app.email?.includes("@student.") ||
        app.email?.includes("@alumni.");
      if (isExistingStudentOrAlumni) return false;

      // If status is submitted, under_review, shortlisted, selected, etc., they definitely filled it
      if (app.status && app.status !== "draft") return true;

      // If status is "draft", only show if the student actually started filling the form
      // (e.g. entered school, marks, degree, parent name, district, or address)
      const hasFilledDetails = Boolean(
        app.twelfth_school_name ||
        app.tenth_school_name ||
        app.father_name ||
        app.mother_name ||
        app.preferred_degree ||
        app.twelfth_cutoff ||
        app.annual_income ||
        app.family_annual_income ||
        (app.district && app.district.trim() !== "") ||
        (app.address && app.address.trim() !== "")
      );

      return hasFilledDetails;
    });

    let filtered = applications.map((app) => {
      let ext = {};
      if (app.additional_remarks) {
        if (typeof app.additional_remarks === "object" && app.additional_remarks !== null) {
          ext = { ...app.additional_remarks };
        } else if (typeof app.additional_remarks === "string") {
          try {
            ext = JSON.parse(app.additional_remarks.trim());
          } catch { }
        }
      }

      const resolvedPhotos = displayPhotos(storedPhotos(app, ext));
      const computedIncome = familyAnnualIncome(app, ext);
      const effectiveCutoff = resolveEffectiveCutoff(app, ext);
      const scoreMeta = scoreApplication(app, ext, computedIncome);

      return {
        ...app,
        ...ext,
        ...scoreMeta,
        twelfth_cutoff: app.twelfth_cutoff ?? effectiveCutoff,
        reviewSections: applicationReview(app),
        family_annual_income: computedIncome,
        volunteer_suggestion: ext.volunteer_suggestion || app.volunteer_suggestion || ext.tele_volunteer_suggestion || "",
        volunteer_name: ext.volunteer_name || app.volunteer_name || ext.tele_volunteer_name || "",
        tele_volunteer_name: ext.tele_volunteer_name || ext.volunteer_name || app.volunteer_name || "",
        tele_volunteer_email: ext.tele_volunteer_email || "",
        tele_volunteer_phone: ext.tele_volunteer_phone || "",
        tele_volunteer_role: ext.tele_volunteer_role || "",
        tele_volunteer_affiliation: ext.tele_volunteer_affiliation || "",
        tele_volunteer_suggestion: ext.tele_volunteer_suggestion || ext.volunteer_suggestion || app.volunteer_suggestion || "",
        physical_volunteer_name: ext.physical_volunteer_name || "",
        physical_volunteer_email: ext.physical_volunteer_email || "",
        physical_volunteer_phone: ext.physical_volunteer_phone || "",
        physical_volunteer_role: ext.physical_volunteer_role || "",
        physical_volunteer_affiliation: ext.physical_volunteer_affiliation || "",
        physical_volunteer_suggestion: ext.physical_volunteer_suggestion || "",
        physical_verification_notes: ext.physical_verification_notes || "",
        physical_student_description: ext.physical_student_description || ext.student_description || "",
        physical_verification_photos: resolvedPhotos,
        front_view_home: resolvedPhotos.front_view_home,
        inside_home: resolvedPhotos.inside_home,
        furniture: resolvedPhotos.furniture,
        with_student: resolvedPhotos.with_student,
        backward: resolvedPhotos.backward,
        // Orientation & Video Interview details
        orientation_meet_link: ext.orientation_meet_link || app.orientation_meet_link || "",
        orientation_start_at: ext.orientation_start_at || app.orientation_start_at || "",
        orientation_end_at: ext.orientation_end_at || app.orientation_end_at || "",
        orientation_completed_at: ext.orientation_completed_at || app.orientation_completed_at || "",
        // Video Interview & Phase 3 Panelists details
        video_interview_link: ext.video_interview_link || ext.google_meet_link || ext.meet_link || "",
        video_interview_time: ext.video_interview_time || "",
        video_interview_event_id: ext.video_interview_event_id || "",
        panel_subadmin_id: ext.panel_subadmin_id || "",
        panel_subadmin_name: ext.panel_subadmin_name || "",
        panel_subadmin_email: ext.panel_subadmin_email || "",
        panel_subadmin_suggestion: ext.panel_subadmin_suggestion || "",
        panel_subadmin_submitted_at: ext.panel_subadmin_submitted_at || "",
        panel_alumni_1_name: ext.panel_alumni_1_name || "",
        panel_alumni_1_email: ext.panel_alumni_1_email || "",
        panel_alumni_1_suggestion: ext.panel_alumni_1_suggestion || "",
        panel_alumni_1_submitted_at: ext.panel_alumni_1_submitted_at || "",
        panel_alumni_2_name: ext.panel_alumni_2_name || "",
        panel_alumni_2_email: ext.panel_alumni_2_email || "",
        panel_alumni_2_suggestion: ext.panel_alumni_2_suggestion || "",
        panel_alumni_2_submitted_at: ext.panel_alumni_2_submitted_at || "",
        panel_event_id: ext.panel_event_id || "",
        panel_assigned_at: ext.panel_assigned_at || "",
        // Resolved Media / Document URLs
        studentPhoto: StorageService.getMediaUrl(ext.studentPhoto || app.student_photo || ""),
        seven_point_five_eligible: Boolean(app.seven_point_five_eligible ?? ext.sevenPointFiveEligible),
        document10thMarksheet: StorageService.getMediaUrl(app.document_10th_marksheet || ""),
        document12thMarksheet: StorageService.getMediaUrl(app.document_12th_marksheet || ""),
        documentAadhaarCard: StorageService.getMediaUrl(app.document_aadhaar_card || ""),
        admission_document_url: StorageService.getMediaUrl(ext.admission_document_key || ""),
      };
    });

    if (req.user && !req.admin) {
      const email = req.user.email?.toLowerCase();
      filtered = filtered.filter(app => email && [
        app.tele_volunteer_email,
        app.physical_volunteer_email,
        app.panel_alumni_1_email,
        app.panel_alumni_2_email,
      ].some(value => value?.toLowerCase() === email));
    }

    // Search query filter (Name, Email, Mobile, Application Number, District)
    if (search && search.trim()) {
      const s = search.trim().toLowerCase();
      filtered = filtered.filter((app) => {
        return (
          app.full_name?.toLowerCase().includes(s) ||
          app.application_number?.toLowerCase().includes(s) ||
          app.mobile_number?.includes(s) ||
          app.email?.toLowerCase().includes(s) ||
          app.district?.toLowerCase().includes(s) ||
          app.preferred_branch?.toLowerCase().includes(s)
        );
      });
    }

    const stats = {
      total: applications ? applications.length : 0,
      submitted: applications ? applications.filter((a) => a.status === "submitted").length : 0,
      draft: applications ? applications.filter((a) => a.status === "draft").length : 0,
      under_review: applications
        ? applications.filter((a) => a.status === "under_review" || a.status === "telephonic_done")
          .length
        : 0,
      shortlisted: applications
        ? applications.filter((a) => a.status === "shortlisted" || a.status === "home_visit_done")
          .length
        : 0,
      selected: applications
        ? applications.filter((a) => a.status === "selected")
          .length
        : 0,
      rejected: applications ? applications.filter((a) => a.status === "rejected").length : 0,
    };

    return res.status(200).json({
      success: true,
      stats: req.admin ? stats : undefined,
      count: filtered.length,
      data: filtered,
    });
  } catch (err) {
    console.error("getAllApplications error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error fetching applications",
      error: err.message,
    });
  }
}

/**
 * @controller  getApplicationById
 * @route       GET /admin/applications/:id
 * @desc        Fetch complete details of a single student application
 */
async function getApplicationById(req, res) {
  try {
    await autoAdvanceExpiredOrientations();
    const { id } = req.params;
    const application = await ApplicationModel.findById(id);

    if (!application) {
      return res.status(404).json({
        success: false,
        message: "Application not found",
      });
    }

    let ext = {};
    if (application.additional_remarks) {
      if (typeof application.additional_remarks === "object" && application.additional_remarks !== null) {
        ext = { ...application.additional_remarks };
      } else if (typeof application.additional_remarks === "string") {
        try {
          ext = JSON.parse(application.additional_remarks.trim());
        } catch { }
      }
    }

    const resolvedPhotos = displayPhotos(storedPhotos(application, ext));

    return res.status(200).json({
      success: true,
      data: {
        ...application,
        ...ext,
        reviewSections: applicationReview(application),
        family_annual_income: familyAnnualIncome(application, ext),
        volunteer_suggestion: ext.volunteer_suggestion || application.volunteer_suggestion || ext.tele_volunteer_suggestion || "",
        volunteer_name: ext.volunteer_name || application.volunteer_name || ext.tele_volunteer_name || "",
        tele_volunteer_name: ext.tele_volunteer_name || ext.volunteer_name || application.volunteer_name || "",
        tele_volunteer_email: ext.tele_volunteer_email || "",
        tele_volunteer_phone: ext.tele_volunteer_phone || "",
        tele_volunteer_role: ext.tele_volunteer_role || "",
        tele_volunteer_affiliation: ext.tele_volunteer_affiliation || "",
        tele_volunteer_suggestion: ext.tele_volunteer_suggestion || ext.volunteer_suggestion || application.volunteer_suggestion || "",
        physical_volunteer_name: ext.physical_volunteer_name || "",
        physical_volunteer_email: ext.physical_volunteer_email || "",
        physical_volunteer_phone: ext.physical_volunteer_phone || "",
        physical_volunteer_role: ext.physical_volunteer_role || "",
        physical_volunteer_affiliation: ext.physical_volunteer_affiliation || "",
        physical_volunteer_suggestion: ext.physical_volunteer_suggestion || "",
        physical_verification_notes: ext.physical_verification_notes || "",
        physical_student_description: ext.physical_student_description || ext.student_description || "",
        physical_verification_photos: resolvedPhotos,
        front_view_home: resolvedPhotos.front_view_home,
        inside_home: resolvedPhotos.inside_home,
        furniture: resolvedPhotos.furniture,
        with_student: resolvedPhotos.with_student,
        backward: resolvedPhotos.backward,
        // Orientation & Video Interview details
        orientation_meet_link: ext.orientation_meet_link || app.orientation_meet_link || "",
        orientation_start_at: ext.orientation_start_at || app.orientation_start_at || "",
        orientation_end_at: ext.orientation_end_at || app.orientation_end_at || "",
        orientation_completed_at: ext.orientation_completed_at || app.orientation_completed_at || "",
        // Video Interview & Phase 3 Panelists details
        video_interview_link: ext.video_interview_link || ext.google_meet_link || ext.meet_link || "",
        video_interview_time: ext.video_interview_time || "",
        video_interview_event_id: ext.video_interview_event_id || "",
        panel_subadmin_id: ext.panel_subadmin_id || "",
        panel_subadmin_name: ext.panel_subadmin_name || "",
        panel_subadmin_email: ext.panel_subadmin_email || "",
        panel_subadmin_suggestion: ext.panel_subadmin_suggestion || "",
        panel_subadmin_submitted_at: ext.panel_subadmin_submitted_at || "",
        panel_alumni_1_name: ext.panel_alumni_1_name || "",
        panel_alumni_1_email: ext.panel_alumni_1_email || "",
        panel_alumni_1_suggestion: ext.panel_alumni_1_suggestion || "",
        panel_alumni_1_submitted_at: ext.panel_alumni_1_submitted_at || "",
        panel_alumni_2_name: ext.panel_alumni_2_name || "",
        panel_alumni_2_email: ext.panel_alumni_2_email || "",
        panel_alumni_2_suggestion: ext.panel_alumni_2_suggestion || "",
        panel_alumni_2_submitted_at: ext.panel_alumni_2_submitted_at || "",
        panel_event_id: ext.panel_event_id || "",
        panel_assigned_at: ext.panel_assigned_at || "",
        // Resolved Media / Document URLs
        studentPhoto: StorageService.getMediaUrl(ext.studentPhoto || application.student_photo || ""),
        seven_point_five_eligible: Boolean(application.seven_point_five_eligible ?? ext.sevenPointFiveEligible),
        document10thMarksheet: StorageService.getMediaUrl(application.document_10th_marksheet || ""),
        document12thMarksheet: StorageService.getMediaUrl(application.document_12th_marksheet || ""),
        documentAadhaarCard: StorageService.getMediaUrl(application.document_aadhaar_card || ""),
        admission_document_url: StorageService.getMediaUrl(ext.admission_document_key || ""),
        twelfth_cutoff: application.twelfth_cutoff ?? resolveEffectiveCutoff(application, ext),
        ...scoreApplication(application, ext, familyAnnualIncome(application, ext)),
      },
    });
  } catch (err) {
    console.error("getApplicationById error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error fetching application details",
      error: err.message,
    });
  }
}

/**
 * @controller  updateApplicationStatus
 * @route       PATCH /admin/applications/:id/status
 * @desc        Update application status
 */
async function updateApplicationStatus(req, res) {
  try {
    const { id } = req.params;
    const status = admissionStatus(req.body.status);
    const { reason, email: directEmail, name: directName, rejectionStage: directRejectionStage } = req.body;

    const allowedStatuses = [
      "draft",
      "submitted",
      "under_review",
      "telephonic_done",
      "televerification_done",
      "physical_verification_in_progress",
      "physical_verification_done",
      "home_visit_done",
      "orientation_scheduled",
      "video_interview_in_progress",
      "video_interview_done",
      "shortlisted",
      "direct_interview_in_progress",
      "direct_interview_done",
      "selected",
      "rejected",
    ];

    if (!status || !allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${allowedStatuses.join(", ")}`,
      });
    }

    const entersDirectInterview = ["video_interview_done", "shortlisted", "direct_interview_in_progress"].includes(status);
    const location = typeof req.body.directInterviewLocation === "string" ? req.body.directInterviewLocation.trim() : "";

    // Load existing record for metadata and email notification
    let existing = null;
    try {
      existing = await ApplicationModel.findById(id);
    } catch (eFind) {
      if (entersDirectInterview) throw eFind;
      console.warn("Could not fetch existing application:", eFind.message);
    }

    const phaseOf = value => [
      ["submitted", "under_review"],
      ["telephonic_done", "televerification_done", "physical_verification_in_progress"],
      ["physical_verification_done", "home_visit_done", "orientation_scheduled", "video_interview_in_progress"],
      ["video_interview_done", "shortlisted", "direct_interview_in_progress"],
      ["direct_interview_done", "selected"]
    ].findIndex(group => group.includes(value));
    const from = phaseOf(existing?.status);
    const to = phaseOf(status);
    if (to > 0 && (from < 0 || to > from + 1)) {
      return res.status(409).json({ success: false, message: "Complete the current verification stage before advancing." });
    }
    if (from === 1 && to === 2) {
      let remarks = existing.additional_remarks || {};
      if (typeof remarks === "string") {
        try { remarks = JSON.parse(remarks); } catch { remarks = {}; }
      }
      const photos = storedPhotos(existing, remarks);
      if (!photoSlots.every(slot => photoKey(photos[slot])) || !remarks.physical_volunteer_suggestion?.trim() || !remarks.physical_student_description?.trim()) {
        return res.status(409).json({ success: false, message: "Complete the physical verification report and all five photos before advancing." });
      }
    }
    if (from === 2 && to === 3) {
      let remarks = existing.additional_remarks || {};
      if (typeof remarks === "string") {
        try { remarks = JSON.parse(remarks); } catch { remarks = {}; }
      }
      const hasAllThree = Boolean(
        String(remarks.panel_subadmin_suggestion || "").trim() &&
        String(remarks.panel_alumni_1_suggestion || "").trim() &&
        String(remarks.panel_alumni_2_suggestion || "").trim()
      );
      if (!hasAllThree) {
        return res.status(409).json({
          success: false,
          message: "All 3 panelists (1 Sub-Admin and 2 Alumni) must submit their suggestions before moving to Phase 4.",
        });
      }
    }

    if (status === "selected" &&
      !["video_interview_done", "shortlisted", "direct_interview_in_progress", "direct_interview_done", "selected"].includes(existing?.status)) {
      return res.status(409).json({ success: false, message: "Complete the final direct interview before approving admission." });
    }

    // Automatically synchronize current_stage and stage_status based on updated status across the 4 phases:
    // First phase: Televerification
    // Second phase: Physical Verification
    // Third phase: Video Call Interview
    // Fourth phase: Direct Interview (Final Stage)
    let current_stage = "Phase 1: Televerification";
    let stage_status = "In Progress";
    if (status === "draft") {
      current_stage = "Draft";
      stage_status = "Not Submitted";
    } else if (status === "submitted") {
      current_stage = "Phase 1: Televerification";
      stage_status = "Application Submitted";
    } else if (status === "under_review") {
      current_stage = "Phase 1: Televerification";
      stage_status = "Televerification In Progress";
    } else if (status === "telephonic_done" || status === "televerification_done") {
      current_stage = "Phase 2: Physical Verification";
      stage_status = "Waiting for Physical Verification";
    } else if (status === "physical_verification_in_progress") {
      current_stage = "Phase 2: Physical Verification";
      stage_status = "Physical Verification In Progress";
    } else if (status === "physical_verification_done" || status === "home_visit_done") {
      current_stage = "Phase 3: Video Call Interview";
      stage_status = "Waiting for Online Orientation";
    } else if (status === "orientation_scheduled") {
      current_stage = "Online Orientation";
      stage_status = "Orientation Scheduled";
    } else if (status === "video_interview_in_progress") {
      current_stage = "Phase 3: Video Call Interview";
      stage_status = "Video Call Interview In Progress";
    } else if (status === "video_interview_done" || status === "shortlisted") {
      current_stage = "Phase 4: Direct Interview";
      stage_status = "Waiting for Direct Interview (Final Stage)";
    } else if (status === "direct_interview_in_progress") {
      current_stage = "Phase 4: Direct Interview";
      stage_status = "Direct Interview In Progress";
    } else if (status === "direct_interview_done") {
      current_stage = "Final Selection";
      stage_status = "Direct Interview Cleared";
    } else if (status === "selected") {
      current_stage = "Final Selection";
      stage_status = "Admission Confirmed";
    } else if (status === "rejected") {
      current_stage = "Closed";
      stage_status = "Rejected";
    }

    const updatePayload = {
      status,
      current_stage,
      stage_status,
    };

    if (entersDirectInterview) {
      if (!existing) return res.status(404).json({ success: false, message: "Application not found." });
      let remarks = existing.additional_remarks || {};
      if (typeof remarks === "string") {
        try { remarks = JSON.parse(remarks); }
        catch { remarks = { customRemarks: existing.additional_remarks }; }
      }
      if (!remarks || typeof remarks !== "object" || Array.isArray(remarks)) remarks = { customRemarks: existing.additional_remarks };
      const venue = location || remarks.direct_interview_location;
      if (typeof venue !== "string" || !venue.trim()) {
        return res.status(400).json({ success: false, message: "Enter the direct interview location." });
      }
      updatePayload.additional_remarks = JSON.stringify({ ...remarks, direct_interview_location: venue.trim() });
    }

    // If status is rejected, persist the rejection reason
    if (status === "rejected") {
      try {
        let additionalRemarks = {};
        if (typeof existing?.additional_remarks === "string") {
          try {
            additionalRemarks = JSON.parse(existing.additional_remarks || "{}");
          } catch {
            additionalRemarks = { customRemarks: existing.additional_remarks };
          }
        } else if (existing?.additional_remarks && typeof existing.additional_remarks === "object") {
          additionalRemarks = { ...existing.additional_remarks };
        }
        const rejectionText = reason || "Application not shortlisted based on verification criteria.";
        additionalRemarks.rejectionReason = rejectionText;

        // Determine which phase was rejected (1: Initial, 2: Televerification, 3: Physical Verification, 4: Video Call, 5: Direct Interview)
        const currentAppStatus = existing?.status || "";
        let computedRejectionStage = 1;
        if (
          currentAppStatus === "direct_interview_done" ||
          currentAppStatus === "direct_interview_in_progress"
        ) {
          computedRejectionStage = 5;
        } else if (
          currentAppStatus === "video_interview_done" ||
          currentAppStatus === "video_interview_in_progress" ||
          currentAppStatus === "shortlisted"
        ) {
          computedRejectionStage = 4;
        } else if (
          currentAppStatus === "physical_verification_done" ||
          currentAppStatus === "physical_verification_in_progress" ||
          currentAppStatus === "home_visit_done"
        ) {
          computedRejectionStage = 3;
        } else if (
          currentAppStatus === "telephonic_done" ||
          currentAppStatus === "televerification_done" ||
          currentAppStatus === "under_review" ||
          additionalRemarks.volunteer_suggestion ||
          additionalRemarks.volunteer_name ||
          existing?.volunteer_name
        ) {
          computedRejectionStage = 2;
        } else {
          computedRejectionStage = 1;
        }

        additionalRemarks.rejectionStage = directRejectionStage || computedRejectionStage;
        updatePayload.additional_remarks = JSON.stringify(additionalRemarks);
      } catch (errRemarks) {
        console.warn("Could not attach rejectionReason to additional_remarks:", errRemarks.message);
      }
    }

    // Automatically generate Google Meet link when advancing to Phase 3 (Video Call Interview)
    if (status === "physical_verification_done" || status === "home_visit_done" || status === "video_interview_in_progress") {
      try {
        let additionalRemarks = {};
        if (typeof existing?.additional_remarks === "string") {
          try {
            additionalRemarks = JSON.parse(existing.additional_remarks || "{}");
          } catch {
            additionalRemarks = { customRemarks: existing.additional_remarks };
          }
        } else if (existing?.additional_remarks && typeof existing.additional_remarks === "object") {
          additionalRemarks = { ...existing.additional_remarks };
        }

        // Only generate if not already generated, or if specifically moving to Phase 3
        if (!additionalRemarks.video_interview_link && !additionalRemarks.google_meet_link) {
          const studentName = existing?.full_name || directName || "Applicant";
          const studentEmail = existing?.email || directEmail || "";
          const applicationNumber = existing?.application_number || "MF-2025-APP";

          const meetingResult = await GoogleMeetService.createMeeting({
            studentName,
            studentEmail,
            applicationNumber,
          });

          if (meetingResult?.meetLink) {
            additionalRemarks.video_interview_link = meetingResult.meetLink;
            additionalRemarks.google_meet_link = meetingResult.meetLink;
            additionalRemarks.video_interview_time = meetingResult.scheduledTime;
            additionalRemarks.video_interview_event_id = meetingResult.eventId;
            updatePayload.additional_remarks = JSON.stringify(additionalRemarks);
            console.log(`[Phase 3 Auto-Meet] Generated meet link for application ${id}: ${meetingResult.meetLink}`);
          }
        }
      } catch (errMeet) {
        console.error("[Phase 3 Auto-Meet] Error generating meet link:", errMeet.message);
      }
    }

    const data = await ApplicationModel.update(id, updatePayload, entersDirectInterview ? existing.updated_at : undefined);
    if (entersDirectInterview && !data) {
      return res.status(409).json({ success: false, message: "The application changed. Reopen it and try again." });
    }

    // If application was rejected, send notification email to student via Resend / SMTP
    let rejectionEmailSent = null;
    if (status === "rejected") {
      let studentEmail = (existing?.email || directEmail || data?.email || "").trim();
      const userId = existing?.user_id || data?.user_id;
      if (!studentEmail && userId) {
        try {
          const { data: userData } = await supabaseAdmin.auth.admin.getUserById(userId);
          studentEmail = (userData?.user?.email || "").trim();
        } catch (userErr) {
          console.warn(`Could not look up auth email for user ${userId}:`, userErr.message);
        }
      }
      const studentName = existing?.full_name || directName || data?.full_name || "Applicant";
      const appNumber = existing?.application_number || data?.application_number || "MF-2025-APP";

      if (studentEmail) {
        const mailResult = await EmailService.sendApplicationRejectionEmail({
          toEmail: studentEmail,
          studentName,
          applicationNumber: appNumber,
          rejectionReason: reason || "",
        }).catch((emailErr) => {
          console.error(`Failed to send rejection email to ${studentEmail}:`, emailErr.message);
          return { success: false, error: emailErr.message };
        });
        rejectionEmailSent = Boolean(mailResult?.success);
      } else {
        rejectionEmailSent = false;
        console.warn(`⚠️ No email found for application ${id}; rejection email skipped.`);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Application status updated to ${status}`,
      ...(rejectionEmailSent !== null ? { emailStatus: { rejectionEmailSent } } : {}),
      data,
    });
  } catch (err) {
    console.error("updateApplicationStatus error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error updating status",
      error: err.message,
    });
  }
}

/**
 * @controller  updateVolunteerSuggestion
 * @route       PATCH /admin/applications/:id/volunteer-suggestion
 * @desc        Update volunteer suggestion note for a student (Tele or Physical)
 */
async function updateVolunteerSuggestion(req, res) {
  try {
    const { id } = req.params;
    const suggestion =
      req.body.suggestion !== undefined
        ? req.body.suggestion
        : req.body.volunteer_suggestion;
    const volunteer_name =
      req.body.volunteer_name !== undefined
        ? req.body.volunteer_name
        : (req.body.volunteerName || req.body.volunteer_name);
    const phase = req.body.phase || "tele"; // "tele" or "physical"
    const volunteer_email = req.body.volunteer_email || req.body.email;
    const volunteer_phone = req.body.volunteer_phone || req.body.phone;
    const volunteer_role = req.body.volunteer_role || req.body.role;
    const volunteer_affiliation = req.body.volunteer_affiliation || req.body.affiliation;

    const existing = await ApplicationModel.findById(id);
    if (!existing) return res.status(404).json({ success: false, message: "Application not found" });
    const targetId = existing.id;
    const uploadedKeys = [];
    const replacedKeys = [];

    let additionalRemarks = {};
    if (typeof existing?.additional_remarks === "string") {
      try {
        additionalRemarks = JSON.parse(existing.additional_remarks.trim() || "{}");
      } catch {
        additionalRemarks = { customRemarks: existing.additional_remarks };
      }
    } else if (existing?.additional_remarks && typeof existing.additional_remarks === "object") {
      additionalRemarks = { ...existing.additional_remarks };
    }

    if (phase === "physical") {
      if (suggestion !== undefined) {
        additionalRemarks.physical_volunteer_suggestion = suggestion;
      }
      if (volunteer_name !== undefined) {
        additionalRemarks.physical_volunteer_name = volunteer_name;
      }
      if (volunteer_email !== undefined) {
        additionalRemarks.physical_volunteer_email = volunteer_email;
      }
      if (volunteer_phone !== undefined) {
        additionalRemarks.physical_volunteer_phone = volunteer_phone;
      }
      if (volunteer_role !== undefined) {
        additionalRemarks.physical_volunteer_role = volunteer_role;
      }
      if (volunteer_affiliation !== undefined) {
        additionalRemarks.physical_volunteer_affiliation = volunteer_affiliation;
      }

      const studentDesc =
        req.body.student_description !== undefined
          ? req.body.student_description
          : req.body.physical_student_description;
      if (studentDesc !== undefined) {
        additionalRemarks.physical_student_description = studentDesc;
        additionalRemarks.student_description = studentDesc;
      }

      if (typeof suggestion !== "string" || !suggestion.trim() || typeof studentDesc !== "string" || !studentDesc.trim()) {
        return res.status(400).json({ success: false, message: "Enter the student description and final recommendation." });
      }

      const previous = storedPhotos(existing, additionalRemarks);
      const incoming = req.body.photos || req.body.physical_verification_photos || {};
      const photos = {};
      for (const slot of photoSlots) {
        const alias = slot.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
        const value = req.body[slot] ?? incoming[slot] ?? incoming[alias] ?? previous[slot];
        if (typeof value === "string" && /^data:image\/(?:jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)) {
          photos[slot] = value;
        } else if (photoKey(value) && photoKey(value) === photoKey(previous[slot])) {
          photos[slot] = photoKey(value);
        } else {
          return res.status(400).json({ success: false, message: `Upload the required photo for ${slot.replace(/_/g, " ")}.` });
        }
      }

      try {
        for (const slot of photoSlots) {
          if (!photos[slot].startsWith("data:")) continue;
          photos[slot] = await StorageService.uploadMedia(photos[slot], "physical_verification", `${targetId}_${slot}`);
          uploadedKeys.push(photos[slot]);
          if (photoKey(previous[slot])) replacedKeys.push(photoKey(previous[slot]));
        }
      } catch (error) {
        await StorageService.deleteMultipleMedia(uploadedKeys);
        throw error;
      }
      Object.assign(additionalRemarks, photos, { physical_verification_photos: photos });
      additionalRemarks.physical_verification_completed_at = new Date().toISOString();
    } else {
      if (suggestion !== undefined) {
        additionalRemarks.volunteer_suggestion = suggestion;
        additionalRemarks.tele_volunteer_suggestion = suggestion;
      }
      if (volunteer_name !== undefined) {
        additionalRemarks.volunteer_name = volunteer_name;
        additionalRemarks.tele_volunteer_name = volunteer_name;
      }
      if (volunteer_email !== undefined) {
        additionalRemarks.tele_volunteer_email = volunteer_email;
      }
      if (volunteer_phone !== undefined) {
        additionalRemarks.tele_volunteer_phone = volunteer_phone;
      }
      if (volunteer_role !== undefined) {
        additionalRemarks.tele_volunteer_role = volunteer_role;
      }
      if (volunteer_affiliation !== undefined) {
        additionalRemarks.tele_volunteer_affiliation = volunteer_affiliation;
      }
    }

    const updatePayload = {
      additional_remarks: JSON.stringify(additionalRemarks),
      ...(phase === "physical"
        ? {
          physical_volunteer_suggestion: suggestion,
          physical_volunteer_name: volunteer_name,
          physical_volunteer_email: volunteer_email,
          physical_volunteer_phone: volunteer_phone,
          physical_volunteer_role: volunteer_role,
          physical_volunteer_affiliation: volunteer_affiliation,
        }
        : {
          volunteer_suggestion: suggestion,
          volunteer_name: volunteer_name,
          tele_volunteer_suggestion: suggestion,
          tele_volunteer_name: volunteer_name,
          tele_volunteer_email: volunteer_email,
          tele_volunteer_phone: volunteer_phone,
          tele_volunteer_role: volunteer_role,
          tele_volunteer_affiliation: volunteer_affiliation,
        }),
    };

    const data = await ApplicationModel.update(targetId, updatePayload, phase === "physical" ? existing.updated_at : undefined);
    if (!data) {
      await StorageService.deleteMultipleMedia(uploadedKeys);
      return res.status(409).json({ success: false, message: "The application changed. Reopen the report and try again." });
    }
    if (phase === "physical") {
      const retained = Object.values(additionalRemarks.physical_verification_photos);
      await StorageService.deleteMultipleMedia(replacedKeys.filter(key => !retained.includes(key)));
    }

    return res.status(200).json({
      success: true,
      message: `${phase === "physical" ? "Physical" : "Telephonic"} volunteer suggestion saved successfully`,
      data: {
        ...(data || existing || {}),
        ...additionalRemarks,
        volunteer_suggestion: additionalRemarks.volunteer_suggestion,
        volunteer_name: additionalRemarks.volunteer_name,
        tele_volunteer_suggestion: additionalRemarks.tele_volunteer_suggestion,
        tele_volunteer_name: additionalRemarks.tele_volunteer_name,
        physical_volunteer_suggestion: additionalRemarks.physical_volunteer_suggestion,
        physical_volunteer_name: additionalRemarks.physical_volunteer_name,
        physical_student_description: additionalRemarks.physical_student_description,
        physical_verification_photos: additionalRemarks.physical_verification_photos,
        front_view_home: additionalRemarks.front_view_home,
        inside_home: additionalRemarks.inside_home,
        furniture: additionalRemarks.furniture,
        with_student: additionalRemarks.with_student,
        backward: additionalRemarks.backward,
      },
    });
  } catch (err) {
    console.error("updateVolunteerSuggestion error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error saving volunteer suggestion",
      error: err.message,
    });
  }
}

/**
 * @controller  assignVolunteer
 * @route       PATCH /admin/applications/:id/assign-volunteer
 * @desc        Assign or reassign volunteer for Televerification or Physical Verification
 */
async function assignVolunteer(req, res) {
  try {
    const { id } = req.params;
    const {
      phase = "tele", // "tele" or "physical"
      name,
      email,
      phone,
      role,
      affiliation,
      eventId,
      eventTitle,
    } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        message: "Volunteer name is required for assignment",
      });
    }

    let existing = null;
    try {
      existing = await ApplicationModel.findById(id);
    } catch (eFind) {
      console.warn("Could not fetch existing application:", eFind.message);
    }

    const targetId = existing?.id || id;
    let additionalRemarks = {};
    if (typeof existing?.additional_remarks === "string") {
      try {
        additionalRemarks = JSON.parse(existing.additional_remarks.trim() || "{}");
      } catch {
        additionalRemarks = { customRemarks: existing.additional_remarks };
      }
    } else if (existing?.additional_remarks && typeof existing.additional_remarks === "object") {
      additionalRemarks = { ...existing.additional_remarks };
    }

    const updatePayload = {};

    if (phase === "physical") {
      if (!["televerification_done", "telephonic_done", "physical_verification_in_progress"].includes(existing?.status)) return res.status(409).json({ success: false, message: "Complete televerification before assigning a home visit." });
      additionalRemarks.physical_volunteer_name = name;
      if (email) additionalRemarks.physical_volunteer_email = email;
      if (phone) additionalRemarks.physical_volunteer_phone = phone;
      if (role) additionalRemarks.physical_volunteer_role = role;
      if (affiliation) additionalRemarks.physical_volunteer_affiliation = affiliation;
      if (eventId) {
        additionalRemarks.physical_event_id = eventId;
        additionalRemarks.event_id = eventId;
      }
      if (eventTitle) {
        additionalRemarks.physical_event_title = eventTitle;
        additionalRemarks.event_title = eventTitle;
      }

      updatePayload.status = "physical_verification_in_progress";
      updatePayload.current_stage = "Phase 2: Physical Verification";
      updatePayload.stage_status = "Physical Verification In Progress";
      updatePayload.physical_volunteer_name = name;
      updatePayload.physical_volunteer_email = email;
      updatePayload.physical_volunteer_phone = phone;
      updatePayload.physical_volunteer_role = role;
      updatePayload.physical_volunteer_affiliation = affiliation;
    } else {
      additionalRemarks.volunteer_name = name;
      additionalRemarks.tele_volunteer_name = name;
      if (email) additionalRemarks.tele_volunteer_email = email;
      if (phone) additionalRemarks.tele_volunteer_phone = phone;
      if (role) additionalRemarks.tele_volunteer_role = role;
      if (affiliation) additionalRemarks.tele_volunteer_affiliation = affiliation;
      if (eventId) {
        additionalRemarks.tele_event_id = eventId;
        additionalRemarks.event_id = eventId;
      }
      if (eventTitle) {
        additionalRemarks.tele_event_title = eventTitle;
        additionalRemarks.event_title = eventTitle;
      }

      if (existing?.status === "submitted" || existing?.status === "draft") {
        updatePayload.status = "under_review";
        updatePayload.current_stage = "Phase 1: Televerification";
        updatePayload.stage_status = "Televerification In Progress";
      }
      updatePayload.volunteer_name = name;
      updatePayload.tele_volunteer_name = name;
      updatePayload.tele_volunteer_email = email;
      updatePayload.tele_volunteer_phone = phone;
      updatePayload.tele_volunteer_role = role;
      updatePayload.tele_volunteer_affiliation = affiliation;
    }

    updatePayload.additional_remarks = JSON.stringify(additionalRemarks);
    const data = await ApplicationModel.update(targetId, updatePayload);
    const appRecord = data || existing || {};
    const phaseLabel = phase === "physical" ? "Physical Verification" : "Televerification";
    const assignedEmail = String(email || "").trim();

    let volunteerEmailSent = false;
    if (assignedEmail) {
      const mailResult = await EmailService.sendVolunteerAssignmentEmail({
        toEmail: assignedEmail,
        volunteerName: name,
        phaseLabel,
        roleLabel: role || "Volunteer",
        eventTitle: eventTitle || "",
        student: appRecord,
      }).catch((mailErr) => {
        console.error(`Failed to send ${phaseLabel} assignment email to ${assignedEmail}:`, mailErr.message);
        return { success: false, error: mailErr.message };
      });
      volunteerEmailSent = Boolean(mailResult?.success);
    } else {
      console.warn(`⚠️ No email provided for volunteer ${name}; ${phaseLabel} assignment email skipped.`);
    }

    return res.status(200).json({
      success: true,
      message: `Volunteer ${name} successfully assigned for ${phaseLabel}`,
      emailStatus: { volunteerEmailSent },
      data: {
        ...appRecord,
        ...additionalRemarks,
        ...updatePayload,
      },
    });
  } catch (err) {
    console.error("assignVolunteer error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error assigning volunteer",
      error: err.message,
    });
  }
}

/**
 * @controller  bulkUpdateVolunteerSuggestions
 * @route       POST /admin/applications/bulk-volunteer-suggestions
 * @desc        Bulk sync volunteer suggestions
 */
async function bulkUpdateVolunteerSuggestions(req, res) {
  try {
    const { suggestions } = req.body;

    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No suggestions provided for sync",
      });
    }

    let updatedCount = 0;
    const errors = [];

    for (const item of suggestions) {
      if (!item.suggestion && item.suggestion !== "") continue;
      const appId = item.id || item.application_id;
      if (!appId) continue;
      try {
        const existing = await ApplicationModel.findById(appId);
        let additionalRemarks = {};
        if (typeof existing?.additional_remarks === "string") {
          try {
            additionalRemarks = JSON.parse(existing.additional_remarks || "{}");
          } catch {
            additionalRemarks = { customRemarks: existing.additional_remarks };
          }
        } else if (existing?.additional_remarks && typeof existing.additional_remarks === "object") {
          additionalRemarks = { ...existing.additional_remarks };
        }

        if (item.suggestion !== undefined) {
          additionalRemarks.volunteer_suggestion = item.suggestion;
        }
        if (item.volunteer_name !== undefined) {
          additionalRemarks.volunteer_name = item.volunteer_name;
        }

        await ApplicationModel.update(appId, {
          additional_remarks: JSON.stringify(additionalRemarks),
        });
        updatedCount++;
      } catch (e) {
        errors.push({ item, error: e.message });
      }
    }

    return res.status(200).json({
      success: true,
      message: `Successfully synchronized ${updatedCount} volunteer suggestions`,
      updatedCount,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (err) {
    console.error("bulkUpdateVolunteerSuggestions error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error syncing volunteer suggestions",
      error: err.message,
    });
  }
}

/**
 * @controller  deleteApplication
 * @route       DELETE /admin/applications/:id
 * @desc        Delete an application record
 */
async function deleteApplication(req, res) {
  try {
    const { id } = req.params;

    // 1. Fetch application to clean up any S3 documents
    const application = await ApplicationModel.findById(id);
    if (application) {
      let ext = {};
      if (application.additional_remarks) {
        try {
          if (application.additional_remarks.startsWith("{")) {
            ext = JSON.parse(application.additional_remarks);
          }
        } catch { }
      }
      const s3KeysToDelete = [
        application.document_10th_marksheet,
        application.document_12th_marksheet,
        application.document_aadhaar_card,
        ext.studentPhoto,
      ].filter((k) => k && typeof k === "string" && !k.startsWith("data:"));

      if (s3KeysToDelete.length > 0) {
        console.log(`[AWS S3] Deleting ${s3KeysToDelete.length} application documents for app ${id}`);
        await StorageService.deleteMultipleMedia(s3KeysToDelete);
      }
    }

    // 2. Delete application record from database
    await ApplicationModel.delete(id);

    return res.status(200).json({
      success: true,
      message: "Application and associated S3 documents deleted successfully",
    });
  } catch (err) {
    console.error("deleteApplication error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error deleting application",
      error: err.message,
    });
  }
}

async function saveVideoInterviewSuggestion(req, res) {
  const suggestion = req.body?.suggestion;
  if (typeof suggestion !== "string" || !suggestion.trim()) {
    return res.status(400).json({ success: false, message: "Enter a video interview suggestion." });
  }
  try {
    const existing = await ApplicationModel.findById(req.params.id);
    if (!existing) return res.status(404).json({ success: false, message: "Application not found." });
    if (!ApplicationModel.isVideoInterviewActive(existing)) {
      return res.status(409).json({ success: false, message: "The video interview is no longer active." });
    }
    let remarks = existing.additional_remarks || {};
    if (typeof remarks === "string") {
      try { remarks = JSON.parse(remarks); }
      catch { remarks = { customRemarks: remarks }; }
    }
    const saved = suggestion.trim();
    const data = await ApplicationModel.update(req.params.id, {
      additional_remarks: { ...remarks, video_volunteer_suggestion: saved },
    }, existing.updated_at);
    if (!data) return res.status(409).json({ success: false, message: "The application changed. Reopen it and try again." });
    return res.json({ success: true, data: { video_volunteer_suggestion: saved } });
  } catch (error) {
    console.error("saveVideoInterviewSuggestion:", error.message);
    return res.status(500).json({ success: false, message: "Unable to save the video interview suggestion." });
  }
}

async function closeAndAdmitApplication(req, res) {
  const {
    collegeName,
    department,
    collegeLocation,
    currentYear,
    closingRemarks,
    admissionDocument,
    admissionDocumentName,
  } = req.body || {};

  if (!String(collegeName || "").trim()) {
    return res.status(400).json({ success: false, message: "College name is required to close the application." });
  }
  if (!String(department || "").trim()) {
    return res.status(400).json({ success: false, message: "Department / branch is required to close the application." });
  }
  if (!String(collegeLocation || "").trim()) {
    return res.status(400).json({ success: false, message: "College location is required to close the application." });
  }
  if (!String(admissionDocument || "").trim()) {
    return res.status(400).json({ success: false, message: "Admission / allotment document upload is required." });
  }

  try {
    const existing = await ApplicationModel.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }

    let documentKey = String(admissionDocument).trim();
    if (documentKey.startsWith("data:")) {
      const prefix = `admit_${existing.application_number || existing.id}`;
      documentKey = await StorageService.uploadMedia(documentKey, "admission_documents", prefix);
    }

    let remarks = existing.additional_remarks || {};
    if (typeof remarks === "string") {
      try { remarks = JSON.parse(remarks); }
      catch { remarks = { customRemarks: remarks }; }
    }

    const closedAt = new Date().toISOString();
    const updatedRemarks = {
      ...remarks,
      admitted_college: String(collegeName).trim(),
      admitted_department: String(department).trim(),
      admitted_location: String(collegeLocation).trim(),
      admitted_year: String(currentYear || "1st Year").trim(),
      admission_closing_remarks: String(closingRemarks || "").trim(),
      admission_document_key: documentKey,
      admission_document_name: String(admissionDocumentName || "").trim() || String(documentKey).split("/").pop() || "Admission Document",
      application_closed: true,
      closed_at: closedAt,
    };

    const updated = await ApplicationModel.update(
      req.params.id,
      {
        status: "selected",
        current_stage: "admitted",
        stage_status: "Application Closed & Admitted",
        additional_remarks: updatedRemarks,
      },
      existing.updated_at
    );

    if (!updated) {
      return res.status(409).json({ success: false, message: "The application changed. Refresh and try again." });
    }

    let studentEmail = existing.email || "";
    if (existing.user_id) {
      try {
        const { data: userRes } = await supabaseAdmin.auth.admin.getUserById(existing.user_id);
        if (!studentEmail && userRes?.user?.email) {
          studentEmail = userRes.user.email;
        }
        const userMeta = userRes?.user?.user_metadata || {};
        const appMeta = userRes?.user?.app_metadata || {};
        await supabaseAdmin.auth.admin.updateUserById(existing.user_id, {
          user_metadata: {
            ...userMeta,
            scholar_collegeName: updatedRemarks.admitted_college,
            scholar_degreeBranch: updatedRemarks.admitted_department,
            scholar_collegeLocation: updatedRemarks.admitted_location,
            scholar_currentYear: updatedRemarks.admitted_year,
            application_closed: true,
          },
          app_metadata: {
            ...appMeta,
            role: appMeta.role === "alumni" ? "alumni" : "student",
          },
        });
      } catch (metaErr) {
        console.error("closeAndAdmitApplication metadata sync error:", metaErr.message);
      }
    }

    let emailSent = false;
    if (studentEmail) {
      try {
        const emailResult = await EmailService.sendMaatramCommunityWelcomeEmail({
          toEmail: studentEmail,
          studentName: existing.full_name || "Scholar",
          applicationNumber: existing.application_number || "",
          collegeName: updatedRemarks.admitted_college,
          department: updatedRemarks.admitted_department,
          collegeLocation: updatedRemarks.admitted_location,
          currentYear: updatedRemarks.admitted_year,
        });
        emailSent = Boolean(emailResult?.success);
      } catch (mailErr) {
        console.warn("closeAndAdmitApplication welcome email warning:", mailErr.message);
      }
    }

    return res.json({
      success: true,
      emailSent,
      message: emailSent
        ? "Application closed, admission confirmed, and welcome email sent to student."
        : "Application closed and admission confirmed.",
      data: {
        ...updated,
        ...updatedRemarks,
        admission_document_url: StorageService.getMediaUrl(documentKey),
      },
    });
  } catch (err) {
    console.error("closeAndAdmitApplication error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error closing application and confirming admission.",
      error: err.message,
    });
  }
}

async function assignPanelists(req, res) {
  const { subAdmin, alumni1, alumni2, eventId } = req.body || {};

  if (!subAdmin?.email || !subAdmin?.name) {
    return res.status(400).json({ success: false, message: "Select 1 Sub-Admin for the interview panel." });
  }
  if (!alumni1?.email || !alumni1?.name || !alumni2?.email || !alumni2?.name) {
    return res.status(400).json({ success: false, message: "Select 2 Alumni panelists for the interview panel." });
  }
  const a1Email = String(alumni1.email).trim().toLowerCase();
  const a2Email = String(alumni2.email).trim().toLowerCase();
  if (a1Email === a2Email) {
    return res.status(400).json({ success: false, message: "Please select 2 different Alumni panelists." });
  }

  try {
    const adminRecord = await AdminService.findByEmail(String(subAdmin.email).trim().toLowerCase());
    if (adminRecord && String(adminRecord.role || "").toLowerCase() === "super_admin") {
      return res.status(400).json({ success: false, message: "Super Admins cannot be assigned as panelist; select a Sub-Admin." });
    }

    const existing = await ApplicationModel.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }

    let remarks = existing.additional_remarks || {};
    if (typeof remarks === "string") {
      try { remarks = JSON.parse(remarks); }
      catch { remarks = { customRemarks: remarks }; }
    }

    let meetLink = remarks.video_interview_link || remarks.google_meet_link || "";
    let meetTime = remarks.video_interview_time || "";
    let meetEventId = remarks.video_interview_event_id || "";

    if (!meetLink) {
      try {
        const meetingResult = await GoogleMeetService.createMeeting({
          studentName: existing.full_name || "Applicant",
          studentEmail: existing.email || "",
          applicationNumber: existing.application_number || "MF-2025-APP",
        });
        meetLink = meetingResult?.meetLink || meetingResult?.hangoutLink || "";
        meetTime = meetingResult?.startTime || "";
        meetEventId = meetingResult?.eventId || "";
      } catch (meetErr) {
        console.warn("assignPanelists Meet generation warning:", meetErr.message);
      }
    }

    const assignedAt = new Date().toISOString();
    const updatedRemarks = {
      ...remarks,
      ...(meetLink ? { video_interview_link: meetLink, google_meet_link: meetLink } : {}),
      ...(meetTime ? { video_interview_time: meetTime } : {}),
      ...(meetEventId ? { video_interview_event_id: meetEventId } : {}),
      panel_subadmin_id: adminRecord?.id || subAdmin.id || "",
      panel_subadmin_name: adminRecord?.name || String(subAdmin.name).trim(),
      panel_subadmin_email: String(subAdmin.email).trim().toLowerCase(),
      panel_alumni_1_name: String(alumni1.name).trim(),
      panel_alumni_1_email: a1Email,
      panel_alumni_2_name: String(alumni2.name).trim(),
      panel_alumni_2_email: a2Email,
      panel_event_id: eventId || remarks.panel_event_id || "",
      panel_assigned_at: assignedAt,
    };

    const updated = await ApplicationModel.update(
      req.params.id,
      {
        status: "video_interview_in_progress",
        current_stage: "Phase 3: Video Call Interview",
        stage_status: "Phase 3 Panelists Assigned",
        additional_remarks: updatedRemarks,
      },
      existing.updated_at
    );

    if (!updated) {
      return res.status(409).json({ success: false, message: "The application changed. Refresh and try again." });
    }

    const panelRecipients = [
      { toEmail: updatedRemarks.panel_subadmin_email, volunteerName: updatedRemarks.panel_subadmin_name, roleLabel: "Sub-Admin Panelist" },
      { toEmail: updatedRemarks.panel_alumni_1_email, volunteerName: updatedRemarks.panel_alumni_1_name, roleLabel: "Alumni Panelist" },
      { toEmail: updatedRemarks.panel_alumni_2_email, volunteerName: updatedRemarks.panel_alumni_2_name, roleLabel: "Alumni Panelist" },
    ];
    const mailResults = await Promise.allSettled(
      panelRecipients.map((p) =>
        EmailService.sendVolunteerAssignmentEmail({
          toEmail: p.toEmail,
          volunteerName: p.volunteerName,
          phaseLabel: "Video Call Interview (Phase 3)",
          roleLabel: p.roleLabel,
          meetLink,
          meetTime,
          student: updated || existing,
        })
      )
    );
    const sentCount = mailResults.filter((r) => r.status === "fulfilled" && r.value?.success).length;
    mailResults.forEach((r, idx) => {
      if (r.status === "rejected") {
        console.error(`Failed to send Phase 3 panel email to ${panelRecipients[idx].toEmail}:`, r.reason?.message || r.reason);
      }
    });

    return res.json({
      success: true,
      message: "3-member interview panel (1 Sub-Admin + 2 Alumni) assigned successfully.",
      emailStatus: { sentCount, totalCount: panelRecipients.length },
      data: {
        ...updated,
        ...updatedRemarks,
      },
    });
  } catch (err) {
    console.error("assignPanelists error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error assigning panelists.",
      error: err.message,
    });
  }
}

async function submitPanelistSuggestion(req, res) {
  const suggestion = req.body?.suggestion;
  if (typeof suggestion !== "string" || !suggestion.trim()) {
    return res.status(400).json({ success: false, message: "Enter a panelist suggestion." });
  }

  const callerEmail = String(req.admin?.email || req.user?.email || "").trim().toLowerCase();
  if (!callerEmail) {
    return res.status(401).json({ success: false, message: "Authentication required." });
  }

  try {
    const existing = await ApplicationModel.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    if (!ApplicationModel.isVideoInterviewActive(existing)) {
      return res.status(409).json({ success: false, message: "The video interview is no longer active." });
    }

    let remarks = existing.additional_remarks || {};
    if (typeof remarks === "string") {
      try { remarks = JSON.parse(remarks); }
      catch { remarks = { customRemarks: remarks }; }
    }

    const subEmail = String(remarks.panel_subadmin_email || "").trim().toLowerCase();
    const a1Email = String(remarks.panel_alumni_1_email || "").trim().toLowerCase();
    const a2Email = String(remarks.panel_alumni_2_email || "").trim().toLowerCase();

    const cleanText = suggestion.trim();
    const now = new Date().toISOString();
    const patch = {};

    if (callerEmail === subEmail) {
      patch.panel_subadmin_suggestion = cleanText;
      patch.panel_subadmin_submitted_at = now;
    } else if (callerEmail === a1Email) {
      patch.panel_alumni_1_suggestion = cleanText;
      patch.panel_alumni_1_submitted_at = now;
    } else if (callerEmail === a2Email) {
      patch.panel_alumni_2_suggestion = cleanText;
      patch.panel_alumni_2_submitted_at = now;
    } else if (req.admin) {
      patch.panel_subadmin_suggestion = cleanText;
      patch.panel_subadmin_submitted_at = now;
    } else {
      return res.status(403).json({ success: false, message: "You are not an assigned panelist for this application." });
    }

    const mergedRemarks = { ...remarks, ...patch };
    const summaryParts = [
      mergedRemarks.panel_subadmin_suggestion
        ? `[Sub-Admin: ${mergedRemarks.panel_subadmin_name || "Sub-Admin"}] ${mergedRemarks.panel_subadmin_suggestion}`
        : null,
      mergedRemarks.panel_alumni_1_suggestion
        ? `[Alumni 1: ${mergedRemarks.panel_alumni_1_name || "Alumni 1"}] ${mergedRemarks.panel_alumni_1_suggestion}`
        : null,
      mergedRemarks.panel_alumni_2_suggestion
        ? `[Alumni 2: ${mergedRemarks.panel_alumni_2_name || "Alumni 2"}] ${mergedRemarks.panel_alumni_2_suggestion}`
        : null,
    ].filter(Boolean);

    if (summaryParts.length > 0) {
      mergedRemarks.video_volunteer_suggestion = summaryParts.join("\n\n");
    }

    const updated = await ApplicationModel.update(
      req.params.id,
      { additional_remarks: mergedRemarks },
      existing.updated_at
    );

    if (!updated) {
      return res.status(409).json({ success: false, message: "The application changed. Reopen it and try again." });
    }

    return res.json({
      success: true,
      message: "Panelist suggestion saved.",
      data: {
        ...patch,
        video_volunteer_suggestion: mergedRemarks.video_volunteer_suggestion || "",
      },
    });
  } catch (err) {
    console.error("submitPanelistSuggestion error:", err);
    return res.status(500).json({ success: false, message: "Unable to save panelist suggestion." });
  }
}

async function generateOrientationMeetLink(req, res) {
  try {
    const { startAt, endAt } = req.body || {};
    const meetingResult = await GoogleMeetService.createMeeting({
      studentName: "Maatram Online Orientation",
      studentEmail: "",
      applicationNumber: `ORIENT-${new Date().toISOString().slice(0, 10)}`,
      scheduledTime: startAt || undefined,
      scheduledEndTime: endAt || undefined,
    });
    const meetLink = meetingResult?.meetLink || meetingResult?.hangoutLink || "";
    return res.json({
      success: Boolean(meetLink),
      meetLink,
      eventId: meetingResult?.eventId || "",
    });
  } catch (err) {
    console.error("generateOrientationMeetLink error:", err);
    return res.status(500).json({ success: false, message: "Unable to generate Google Meet link." });
  }
}

async function scheduleOrientation(req, res) {
  const { applicationIds, startAt, endAt, meetLink } = req.body || {};

  if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
    return res.status(400).json({ success: false, message: "Select at least one applicant for orientation." });
  }
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return res.status(400).json({ success: false, message: "Provide valid orientation start and end times (end must be after start)." });
  }

  try {
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();
    const existingApps = [];
    for (const id of applicationIds) {
      const existing = await ApplicationModel.findById(id);
      if (existing) existingApps.push(existing);
    }

    let finalMeetLink = typeof meetLink === "string" ? meetLink.trim() : "";
    if (!finalMeetLink) {
      try {
        const meetingResult = await GoogleMeetService.createMeeting({
          studentName: "Maatram Online Orientation",
          studentEmail: "",
          attendeeEmails: existingApps.map((a) => a.email).filter(Boolean),
          applicationNumber: `ORIENT-${new Date(startMs).toISOString().slice(0, 10)}`,
          scheduledTime: startIso,
          scheduledEndTime: endIso,
        });
        finalMeetLink = meetingResult?.meetLink || meetingResult?.hangoutLink || "";
      } catch (meetErr) {
        console.warn("scheduleOrientation Meet generation warning:", meetErr.message);
      }
    }
    if (!finalMeetLink) {
      finalMeetLink = "https://meet.google.com/new";
    }

    const updatedApps = [];
    for (const existing of existingApps) {
      let remarks = existing.additional_remarks || {};
      if (typeof remarks === "string") {
        try { remarks = JSON.parse(remarks); } catch { remarks = { customRemarks: remarks }; }
      }
      const updatedRemarks = {
        ...remarks,
        orientation_meet_link: finalMeetLink,
        orientation_start_at: startIso,
        orientation_end_at: endIso,
      };
      const updated = await ApplicationModel.update(
        existing.id,
        {
          status: "orientation_scheduled",
          current_stage: "Online Orientation",
          stage_status: "Orientation Scheduled",
          additional_remarks: updatedRemarks,
        },
        existing.updated_at
      );
      if (updated) {
        updatedApps.push({ ...updated, ...updatedRemarks });
      }
    }

    return res.json({
      success: true,
      message: `Online Orientation scheduled for ${updatedApps.length} applicant(s).`,
      data: updatedApps,
      meetLink: finalMeetLink,
      startAt: startIso,
      endAt: endIso,
    });
  } catch (err) {
    console.error("scheduleOrientation error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error scheduling online orientation.",
      error: err.message,
    });
  }
}

module.exports = {
  autoAdvanceExpiredOrientations,
  generateOrientationMeetLink,
  scheduleOrientation,
  saveVideoInterviewSuggestion,
  assignPanelists,
  submitPanelistSuggestion,
  getAllApplications,
  getApplicationById,
  updateApplicationStatus,
  closeAndAdmitApplication,
  updateVolunteerSuggestion,
  assignVolunteer,
  bulkUpdateVolunteerSuggestions,
  deleteApplication,
};
