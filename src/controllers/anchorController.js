const { supabaseAdmin } = require("../config/supabase");
const { listAllAuthUsers } = require("./adminDirectoryController");
const { buildProfile } = require("./scholarProfileController");
const { memberRole } = require("../services/membershipService");
const { GoogleMeetService } = require("../services/googleMeetService");
const { EmailService } = require("../services/emailService");

function normalizeCollege(name) {
  return String(name || "").trim().toLowerCase();
}

function normalizeYear(year) {
  const raw = String(year || "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "all years") return "";
  const digit = raw.match(/\d+/)?.[0];
  if (digit) return digit;
  if (raw.includes("first")) return "1";
  if (raw.includes("second")) return "2";
  if (raw.includes("third")) return "3";
  if (raw.includes("fourth")) return "4";
  return raw;
}

async function getStudentsForCollege(collegeName, assignedYear = "") {
  const target = normalizeCollege(collegeName);
  const targetYear = normalizeYear(assignedYear);
  if (!target) return [];

  const [users, { data: applications, error: appErr }] = await Promise.all([
    listAllAuthUsers(),
    supabaseAdmin.from("applications").select("*"),
  ]);
  if (appErr) throw appErr;

  const appMap = new Map();
  (applications || []).forEach((app) => {
    if (app.user_id) appMap.set(app.user_id, app);
  });

  const studentUsers = (users || []).filter(
    (u) => memberRole(appMap.get(u.id), u.app_metadata?.role) === "student"
  );

  return studentUsers
    .map((u) => {
      const app = appMap.get(u.id);
      const built = buildProfile({ user: u, app });
      const profile = built.values;
      return {
        id: u.id,
        user_id: u.id,
        email: u.email || profile.email || "",
        full_name: profile.fullName || u.user_metadata?.full_name || "Scholar",
        roll_number: profile.rollNumber || profile.applicationNumber || "",
        application_number: profile.applicationNumber || "",
        phone: profile.mobileNumber || "",
        dob: profile.dob || "",
        gender: profile.gender || "",
        district: profile.district || "",
        college: profile.collegeName || "",
        degree: profile.degreeBranch || "",
        year: profile.currentYear || "",
        cgpa: profile.cgpa || "",
        attendance: profile.attendance || "",
        studentPhoto: profile.studentPhoto || "",
        academic_records: Array.isArray(u.user_metadata?.academic_records) ? u.user_metadata.academic_records : [],
        profile_sections: built.sections,
        profile,
      };
    })
    .filter((s) => {
      if (normalizeCollege(s.college) !== target) return false;
      if (targetYear && normalizeYear(s.year) !== targetYear) return false;
      return true;
    });
}

/**
 * POST /admin/anchors/register
 * Alumni submits a request to register as a College Anchor.
 */
async function registerAnchor(req, res) {
  try {
    const email = String(req.user?.email || req.body?.alumni_email || "").trim().toLowerCase();
    const name = String(req.body?.alumni_name || req.user?.user_metadata?.full_name || email.split("@")[0] || "").trim();
    if (!email || !name) {
      return res.status(400).json({ success: false, message: "Alumni name and email are required." });
    }

    const { data: existing } = await supabaseAdmin
      .from("anchor_requests")
      .select("*")
      .ilike("alumni_email", email)
      .maybeSingle();

    if (existing && existing.status === "assigned") {
      return res.status(200).json({
        success: true,
        message: "You are already assigned as an Anchor.",
        data: existing,
      });
    }

    const payload = {
      alumni_user_id: req.user?.id || existing?.alumni_user_id || null,
      alumni_name: name,
      alumni_email: email,
      alumni_phone: String(req.body?.alumni_phone || req.user?.user_metadata?.phone || "").trim(),
      alumni_batch: String(req.body?.alumni_batch || req.user?.user_metadata?.batch || "").trim(),
      alumni_company: String(req.body?.alumni_company || req.user?.user_metadata?.company || "").trim(),
      preferred_college: String(req.body?.preferred_college || "").trim(),
      motivation: String(req.body?.motivation || "").trim(),
      status: "pending",
      updated_at: new Date().toISOString(),
    };

    const { data, error } = existing
      ? await supabaseAdmin.from("anchor_requests").update(payload).eq("id", existing.id).select("*").single()
      : await supabaseAdmin.from("anchor_requests").insert([payload]).select("*").single();

    if (error) throw error;
    return res.status(200).json({
      success: true,
      message: "Anchor registration request sent to Admin.",
      data,
    });
  } catch (err) {
    console.error("registerAnchor error:", err);
    return res.status(500).json({ success: false, message: "Failed to submit anchor registration.", error: err.message });
  }
}

/**
 * GET /admin/anchors/me
 * Returns the alumni's anchor request, assigned college students, groups, and meets.
 */
async function getMyAnchorWorkspace(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    if (!email) return res.status(401).json({ success: false, message: "Authentication required." });

    const { data: request, error } = await supabaseAdmin
      .from("anchor_requests")
      .select("*")
      .ilike("alumni_email", email)
      .maybeSingle();

    if (error) throw error;
    if (!request || request.status !== "assigned" || !request.assigned_college) {
      return res.status(200).json({
        success: true,
        data: {
          request: request || null,
          students: [],
          groups: [],
          meets: [],
        },
      });
    }

    const [students, { data: groups, error: grpErr }, { data: meets, error: meetErr }] = await Promise.all([
      getStudentsForCollege(request.assigned_college, request.assigned_year),
      supabaseAdmin.from("anchor_groups").select("*").eq("anchor_email", email).order("created_at", { ascending: false }),
      supabaseAdmin.from("anchor_meets").select("*").eq("anchor_email", email).order("start_at", { ascending: false }),
    ]);

    if (grpErr) throw grpErr;
    if (meetErr) throw meetErr;

    return res.status(200).json({
      success: true,
      data: {
        request,
        students,
        groups: groups || [],
        meets: meets || [],
      },
    });
  } catch (err) {
    console.error("getMyAnchorWorkspace error:", err);
    return res.status(500).json({ success: false, message: "Failed to load anchor workspace.", error: err.message });
  }
}

/**
 * POST /admin/anchors/groups
 * Anchor creates a group/class with selected college students (Admin included automatically) & emails them.
 */
async function createAnchorGroup(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    if (!email) return res.status(401).json({ success: false, message: "Authentication required." });

    const { data: request, error: reqErr } = await supabaseAdmin
      .from("anchor_requests")
      .select("*")
      .eq("alumni_email", email)
      .maybeSingle();

    if (reqErr) throw reqErr;
    if (!request || request.status !== "assigned" || !request.assigned_college) {
      return res.status(403).json({ success: false, message: "No college assigned to you as an Anchor yet." });
    }

    const groupName = String(req.body?.group_name || "").trim();
    const selectedStudents = Array.isArray(req.body?.students) ? req.body.students : [];
    if (!groupName) {
      return res.status(400).json({ success: false, message: "Group / class name is required." });
    }
    if (selectedStudents.length === 0) {
      return res.status(400).json({ success: false, message: "Select at least one student for the group." });
    }

    const sanitizedStudents = selectedStudents
      .filter((s) => s && s.email)
      .map((s) => ({
        user_id: s.user_id || s.id || "",
        email: String(s.email).trim().toLowerCase(),
        full_name: String(s.full_name || "Scholar").trim(),
        roll_number: String(s.roll_number || "").trim(),
        degree: String(s.degree || "").trim(),
        year: String(s.year || "").trim(),
        phone: String(s.phone || "").trim(),
      }));

    const { data: group, error: insErr } = await supabaseAdmin
      .from("anchor_groups")
      .insert([{
        anchor_email: email,
        anchor_name: request.alumni_name,
        college_name: request.assigned_college,
        assigned_year: request.assigned_year || "All Years",
        group_name: groupName,
        includes_admin: true,
        students: sanitizedStudents,
      }])
      .select("*")
      .single();

    if (insErr) throw insErr;

    // Notify all selected students via email (best effort, non-blocking failure)
    Promise.allSettled(
      sanitizedStudents.map((s) =>
        EmailService.sendAnchorGroupCreatedEmail({
          toEmail: s.email,
          studentName: s.full_name,
          anchorName: request.alumni_name,
          groupName,
          collegeName: request.assigned_college,
        })
      )
    ).catch(() => {});

    return res.status(201).json({
      success: true,
      message: `Group "${groupName}" created and ${sanitizedStudents.length} student(s) notified.`,
      data: group,
    });
  } catch (err) {
    console.error("createAnchorGroup error:", err);
    return res.status(500).json({ success: false, message: "Failed to create anchor group.", error: err.message });
  }
}

/**
 * POST /admin/anchors/meets/generate-link
 * Generates a live Google Meet link to preview/populate in the form field.
 */
async function generateAnchorMeetLink(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    if (!email) return res.status(401).json({ success: false, message: "Authentication required." });

    const { group_id, title, start_at, end_at } = req.body || {};
    let attendeeEmails = [email];
    let groupLabel = "Anchor Mentorship";

    if (group_id) {
      const { data: group } = await supabaseAdmin
        .from("anchor_groups")
        .select("*")
        .eq("id", group_id)
        .eq("anchor_email", email)
        .maybeSingle();
      if (group) {
        groupLabel = `${group.group_name} (${group.college_name})`;
        const groupStudents = Array.isArray(group.students) ? group.students : [];
        attendeeEmails = [email, ...groupStudents.map((s) => s.email).filter(Boolean)];
      }
    }

    const meetResult = await GoogleMeetService.createMeeting({
      studentName: groupLabel,
      studentEmail: email,
      attendeeEmails,
      applicationNumber: String(title || "Monthly Anchor Meet").trim(),
      scheduledTime: start_at ? new Date(start_at).toISOString() : undefined,
      scheduledEndTime: end_at ? new Date(end_at).toISOString() : undefined,
    });

    if (meetResult.isFallback) {
      return res.status(400).json({
        success: false,
        message: `Google Meet API failed (${meetResult.error || "token expired"}). Refresh GOOGLE_REFRESH_TOKEN in Backend/.env or paste a Google Meet link.`,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        meetLink: meetResult.meetLink,
        eventId: meetResult.eventId || "",
      },
    });
  } catch (err) {
    console.error("generateAnchorMeetLink error:", err);
    return res.status(500).json({ success: false, message: "Failed to generate Google Meet link.", error: err.message });
  }
}

/**
 * POST /admin/anchors/meets
 * Anchor schedules a Google Meet inside a created group, saves it, and emails group students.
 */
async function createAnchorMeet(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    if (!email) return res.status(401).json({ success: false, message: "Authentication required." });

    const { group_id, title, meet_month, start_at, end_at, meet_link } = req.body || {};
    if (!group_id || !title || !start_at || !end_at) {
      return res.status(400).json({ success: false, message: "Group, title, start time, and end time are required." });
    }

    const startMs = Date.parse(start_at);
    const endMs = Date.parse(end_at);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return res.status(400).json({ success: false, message: "End time must be after start time." });
    }

    const { data: group, error: grpErr } = await supabaseAdmin
      .from("anchor_groups")
      .select("*")
      .eq("id", group_id)
      .eq("anchor_email", email)
      .maybeSingle();

    if (grpErr) throw grpErr;
    if (!group) {
      return res.status(404).json({ success: false, message: "Anchor group not found." });
    }

    const groupStudents = Array.isArray(group.students) ? group.students : [];
    const attendeeEmails = [
      email,
      ...groupStudents.map((s) => s.email).filter(Boolean),
    ];

    const customMeetLink = String(meet_link || "").trim();
    let finalMeetLink = customMeetLink;
    let finalEventId = "";

    if (!customMeetLink) {
      const meetResult = await GoogleMeetService.createMeeting({
        studentName: `${group.group_name} (${group.college_name})`,
        studentEmail: email,
        attendeeEmails,
        applicationNumber: String(title).trim(),
        scheduledTime: new Date(startMs).toISOString(),
        scheduledEndTime: new Date(endMs).toISOString(),
      });

      if (meetResult.isFallback) {
        return res.status(400).json({
          success: false,
          message: `Google Meet API failed (${meetResult.error || "token expired"}). Refresh GOOGLE_REFRESH_TOKEN in Backend/.env or paste a Google Meet link.`,
        });
      }
      finalMeetLink = meetResult.meetLink;
      finalEventId = meetResult.eventId || "";
    }

    const { data: meet, error: insErr } = await supabaseAdmin
      .from("anchor_meets")
      .insert([{
        group_id: group.id,
        anchor_email: email,
        anchor_name: group.anchor_name,
        college_name: group.college_name,
        assigned_year: group.assigned_year || "All Years",
        title: String(title).trim(),
        meet_month: String(meet_month || "").trim() || new Date(startMs).toLocaleString("en-IN", { month: "long", year: "numeric" }),
        meet_link: finalMeetLink,
        event_id: finalEventId,
        start_at: new Date(startMs).toISOString(),
        end_at: new Date(endMs).toISOString(),
      }])
      .select("*")
      .single();

    if (insErr) throw insErr;

    Promise.allSettled(
      groupStudents.map((s) =>
        EmailService.sendAnchorMeetScheduledEmail({
          toEmail: s.email,
          studentName: s.full_name,
          anchorName: group.anchor_name,
          groupName: group.group_name,
          collegeName: group.college_name,
          meetTitle: meet.title,
          meetLink: meet.meet_link,
          startAt: meet.start_at,
          endAt: meet.end_at,
        })
      )
    ).catch(() => {});

    return res.status(201).json({
      success: true,
      message: "Anchor Meet created and emailed to all group students.",
      data: meet,
    });
  } catch (err) {
    console.error("createAnchorMeet error:", err);
    return res.status(500).json({ success: false, message: "Failed to create anchor meet.", error: err.message });
  }
}

/**
 * PATCH /admin/anchors/meets/:meetId/discussion
 * Anchor submits discussion notes after the meeting.
 */
async function submitMeetDiscussion(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    const { meetId } = req.params;
    const notes = String(req.body?.discussion_notes || "").trim();
    if (!notes) {
      return res.status(400).json({ success: false, message: "Please enter the meeting discussion summary." });
    }

    const { data: existing, error: findErr } = await supabaseAdmin
      .from("anchor_meets")
      .select("*")
      .eq("id", meetId)
      .eq("anchor_email", email)
      .maybeSingle();

    if (findErr) throw findErr;
    if (!existing) {
      return res.status(404).json({ success: false, message: "Anchor meeting not found." });
    }

    const { data: updated, error: updErr } = await supabaseAdmin
      .from("anchor_meets")
      .update({
        discussion_notes: notes,
        discussion_submitted_at: new Date().toISOString(),
      })
      .eq("id", meetId)
      .select("*")
      .single();

    if (updErr) throw updErr;
    return res.status(200).json({
      success: true,
      message: "Meeting discussion saved and shared with Admin.",
      data: updated,
    });
  } catch (err) {
    console.error("submitMeetDiscussion error:", err);
    return res.status(500).json({ success: false, message: "Failed to save meeting discussion.", error: err.message });
  }
}

/**
 * GET /admin/anchors/student-meets
 * Student fetches Anchor groups they belong to and all scheduled Anchor meets.
 */
async function getStudentAnchorMeets(req, res) {
  try {
    const email = String(req.user?.email || "").trim().toLowerCase();
    if (!email) return res.status(401).json({ success: false, message: "Authentication required." });

    const [{ data: allGroups, error: grpErr }, { data: allMeets, error: meetErr }] = await Promise.all([
      supabaseAdmin.from("anchor_groups").select("*").order("created_at", { ascending: false }),
      supabaseAdmin.from("anchor_meets").select("*").order("start_at", { ascending: false }),
    ]);
    if (grpErr) throw grpErr;
    if (meetErr) throw meetErr;

    const myGroups = (allGroups || []).filter((g) =>
      Array.isArray(g.students) && g.students.some((s) => String(s?.email || "").trim().toLowerCase() === email)
    );
    const myGroupIds = new Set(myGroups.map((g) => g.id));
    const groupMap = new Map(myGroups.map((g) => [g.id, g]));

    const myMeets = (allMeets || [])
      .filter((m) => myGroupIds.has(m.group_id))
      .map((m) => ({
        ...m,
        group_name: groupMap.get(m.group_id)?.group_name || "",
      }));

    return res.status(200).json({
      success: true,
      data: {
        groups: myGroups,
        meets: myMeets,
      },
    });
  } catch (err) {
    console.error("getStudentAnchorMeets error:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch student anchor meets.", error: err.message });
  }
}

/**
 * GET /admin/anchors/requests
 * Admin views all anchor registration requests, created groups, and meeting discussion notes.
 */
async function getAllAnchorRequests(req, res) {
  try {
    const [{ data: requests, error: rErr }, { data: groups, error: gErr }, { data: meets, error: mErr }] = await Promise.all([
      supabaseAdmin.from("anchor_requests").select("*").order("created_at", { ascending: false }),
      supabaseAdmin.from("anchor_groups").select("*").order("created_at", { ascending: false }),
      supabaseAdmin.from("anchor_meets").select("*").order("start_at", { ascending: false }),
    ]);
    if (rErr) throw rErr;
    if (gErr) throw gErr;
    if (mErr) throw mErr;

    return res.status(200).json({
      success: true,
      data: {
        requests: requests || [],
        groups: groups || [],
        meets: meets || [],
      },
    });
  } catch (err) {
    console.error("getAllAnchorRequests error:", err);
    return res.status(500).json({ success: false, message: "Failed to load anchor requests.", error: err.message });
  }
}

/**
 * PATCH /admin/anchors/requests/:id/assign
 * Admin assigns a college to an alumni anchor request (or rejects it).
 */
async function assignCollegeToAnchor(req, res) {
  try {
    const { id } = req.params;
    const assignedCollege = String(req.body?.assigned_college || "").trim();
    const assignedYear = String(req.body?.assigned_year || "All Years").trim() || "All Years";
    const action = req.body?.action === "reject" ? "reject" : "assign";

    if (action === "assign" && !assignedCollege) {
      return res.status(400).json({ success: false, message: "Please select a college to assign." });
    }

    const updatePayload =
      action === "reject"
        ? { status: "rejected", updated_at: new Date().toISOString() }
        : {
            status: "assigned",
            assigned_college: assignedCollege,
            assigned_year: assignedYear,
            assigned_by: req.admin?.email || "Admin",
            assigned_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };

    const { data, error } = await supabaseAdmin
      .from("anchor_requests")
      .update(updatePayload)
      .eq("id", id)
      .select("*")
      .single();

    if (error) throw error;
    return res.status(200).json({
      success: true,
      message: action === "reject" ? "Anchor request rejected." : `Assigned ${assignedCollege} to ${data.alumni_name}.`,
      data,
    });
  } catch (err) {
    console.error("assignCollegeToAnchor error:", err);
    return res.status(500).json({ success: false, message: "Failed to assign college to anchor.", error: err.message });
  }
}

module.exports = {
  registerAnchor,
  getMyAnchorWorkspace,
  createAnchorGroup,
  generateAnchorMeetLink,
  createAnchorMeet,
  submitMeetDiscussion,
  getStudentAnchorMeets,
  getAllAnchorRequests,
  assignCollegeToAnchor,
};
