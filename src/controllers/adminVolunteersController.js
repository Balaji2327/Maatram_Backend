const { VolunteerModel } = require("../models/Volunteer");
const { EmailService } = require("../services/emailService");
const { supabaseAdmin } = require("../config/supabase");

/**
 * @controller  registerVolunteer
 * @route       POST /admin/volunteers/register
 * @desc        Register student or alumni as a foundation volunteer
 */
async function registerVolunteer(req, res) {
  try {
    const {
      email,
      name,
      role,
      phone,
      college,
      department,
      year_of_study,
      company,
      designation,
      batch,
      skills,
      available_for_physical,
      base_district,
      covered_locations,
      pincode,
      available_days,
      available_time_slot,
    } = req.body;

    if (!email || !name) {
      return res.status(400).json({
        success: false,
        message: "Name and email are required for volunteer registration.",
      });
    }

    const volunteer = await VolunteerModel.register({
      name,
      email,
      role: role === "alumni" ? "alumni" : "student",
      phone,
      college,
      department,
      year_of_study,
      company,
      designation,
      batch,
      skills,
      available_for_physical,
      base_district,
      covered_locations,
      pincode,
      available_days,
      available_time_slot,
    });

    return res.status(201).json({
      success: true,
      message: `Congratulations ${name}! You are successfully registered as a Maatram Foundation volunteer.`,
      data: volunteer,
    });
  } catch (err) {
    console.error("registerVolunteer error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error registering volunteer",
    });
  }
}

/**
 * @controller  getRegisteredVolunteers
 * @route       GET /admin/volunteers/list
 * @desc        Get all registered volunteers
 */
async function getRegisteredVolunteers(req, res) {
  try {
    const volunteers = await VolunteerModel.getAll();
    return res.status(200).json({
      success: true,
      data: volunteers,
      count: volunteers.length,
    });
  } catch (err) {
    console.error("getRegisteredVolunteers error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error fetching registered volunteers",
    });
  }
}

/**
 * @controller  checkVolunteerStatus
 * @route       GET /admin/volunteers/status/:email
 * @desc        Check if user is already registered as a volunteer
 */
async function checkVolunteerStatus(req, res) {
  try {
    const { email } = req.params;
    const volunteer = await VolunteerModel.getByEmail(email);
    return res.status(200).json({
      success: true,
      isRegistered: !!volunteer,
      data: volunteer || null,
    });
  } catch (err) {
    console.error("checkVolunteerStatus error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error checking volunteer status",
    });
  }
}

/**
 * @controller  updateVolunteerAvailability
 * @route       PATCH /admin/volunteers/availability
 * @desc        Update volunteer's physical verification location & availability
 */
async function updateVolunteerAvailability(req, res) {
  try {
    const {
      email,
      name,
      role,
      available_for_physical,
      base_district,
      covered_locations,
      pincode,
      available_days,
      available_time_slot,
    } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: "Volunteer email is required to update availability.",
      });
    }

    const updated = await VolunteerModel.updateAvailability(email, {
      name,
      role,
      available_for_physical,
      base_district,
      covered_locations,
      pincode,
      available_days,
      available_time_slot,
    });

    return res.status(200).json({
      success: true,
      message: "Physical verification availability & location updated.",
      data: updated,
    });
  } catch (err) {
    console.error("updateVolunteerAvailability error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error updating volunteer availability",
    });
  }
}

/**
 * @controller  requestDistrictVolunteers
 * @route       POST /admin/volunteers/request-district
 * @desc        Request physical verification volunteers from students/alumni in a specific district
 */
async function requestDistrictVolunteers(req, res) {
  try {
    const { district, applicantId, applicantName, applicantVillage, message, recipients, sendEmail = false } = req.body;

    if (!district || !String(district).trim()) {
      return res.status(400).json({
        success: false,
        message: "District is required to send a volunteer request.",
      });
    }

    if (!Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Select at least one student or alumni member in this district.",
      });
    }

    const cleanDistrict = String(district).trim();
    const shouldSendEmail = Boolean(sendEmail);
    let sentCount = 0;
    let failedCount = 0;

    if (shouldSendEmail) {
      for (const r of recipients) {
        const email = String(r?.email || "").trim().toLowerCase();
        if (!email) {
          failedCount++;
          continue;
        }
        try {
          const result = await EmailService.sendDistrictVolunteerRequest({
            toEmail: email,
            toName: r?.name || "Maatram Member",
            district: cleanDistrict,
            applicantName: applicantName || "",
            applicantVillage: applicantVillage || "",
            customMessage: message || "",
          });
          if (result?.success) sentCount++;
          else failedCount++;
        } catch {
          failedCount++;
        }
      }
    }

    // Persist in-portal request for the selected students/alumni
    const normalizedRecipients = recipients
      .map((r) => ({
        email: String(r?.email || "").trim().toLowerCase(),
        name: r?.name || "Maatram Member",
        role: r?.role || "student",
        status: "pending",
      }))
      .filter((r) => Boolean(r.email));

    const { error: insertErr } = await supabaseAdmin.from("posts").insert([
      {
        title: `Physical Volunteer Request: ${cleanDistrict}`,
        content: JSON.stringify({
          district: cleanDistrict,
          applicantId: applicantId || null,
          applicantName: applicantName || "",
          applicantVillage: applicantVillage || "",
          message: message || "",
          sendEmail: shouldSendEmail,
          recipientCount: normalizedRecipients.length,
          sentCount,
          failedCount,
          recipients: normalizedRecipients,
          requested_at: new Date().toISOString(),
        }),
        category: "__SYSTEM_VOLUNTEER_REQUEST__",
        location: cleanDistrict.toLowerCase(),
        schedule_date: new Date().toISOString(),
        author_name: req.admin?.email || "Admin",
      },
    ]);
    if (insertErr) throw insertErr;

    return res.status(200).json({
      success: true,
      message: shouldSendEmail
        ? sentCount > 0
          ? `Portal request created and email sent to ${sentCount} member${sentCount === 1 ? "" : "s"} in ${cleanDistrict}.`
          : `Portal request created for ${normalizedRecipients.length} member${normalizedRecipients.length === 1 ? "" : "s"} in ${cleanDistrict} (email delivery failed).`
        : `Portal request sent to ${normalizedRecipients.length} member${normalizedRecipients.length === 1 ? "" : "s"} in ${cleanDistrict} (no email sent).`,
      data: {
        district: cleanDistrict,
        sendEmail: shouldSendEmail,
        total: normalizedRecipients.length,
        sentCount,
        failedCount,
      },
    });
  } catch (err) {
    console.error("requestDistrictVolunteers error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error sending district volunteer request",
    });
  }
}

/**
 * @controller  getVolunteerRequestsForUser
 * @route       GET /admin/volunteers/requests/:email
 * @desc        Fetch pending/accepted physical verification requests addressed to a student or alumni
 */
async function getVolunteerRequestsForUser(req, res) {
  try {
    const cleanEmail = String(req.params.email || "").trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(200).json({ success: true, data: [] });
    }

    const { data: rows, error } = await supabaseAdmin
      .from("posts")
      .select("id, title, content, schedule_date, author_name")
      .eq("category", "__SYSTEM_VOLUNTEER_REQUEST__")
      .order("id", { ascending: false });

    if (error) throw error;

    const matching = [];
    for (const row of rows || []) {
      try {
        const parsed = JSON.parse(row.content || "{}");
        const recipient = (parsed.recipients || []).find(
          (r) => String(r?.email || "").trim().toLowerCase() === cleanEmail
        );
        if (recipient && recipient.status !== "declined") {
          matching.push({
            id: row.id,
            title: row.title,
            district: parsed.district || "",
            applicantId: parsed.applicantId || null,
            applicantName: parsed.applicantName || "",
            applicantVillage: parsed.applicantVillage || "",
            message: parsed.message || "",
            requested_at: parsed.requested_at || row.schedule_date,
            status: recipient.status || "pending",
          });
        }
      } catch {
        // ignore malformed row
      }
    }

    return res.status(200).json({ success: true, data: matching });
  } catch (err) {
    console.error("getVolunteerRequestsForUser error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error fetching volunteer requests",
    });
  }
}

/**
 * @controller  respondToDistrictVolunteerRequest
 * @route       POST /admin/volunteers/requests/:id/respond
 * @desc        Student/Alumni accepts or declines a district physical volunteer request
 */
async function respondToDistrictVolunteerRequest(req, res) {
  try {
    const { id } = req.params;
    const { email, name, role, action } = req.body;
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (!cleanEmail || !["accept", "decline"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Valid email and action ('accept' or 'decline') are required.",
      });
    }

    const { data: postRow, error: fetchErr } = await supabaseAdmin
      .from("posts")
      .select("id, content")
      .eq("id", id)
      .eq("category", "__SYSTEM_VOLUNTEER_REQUEST__")
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!postRow) {
      return res.status(404).json({ success: false, message: "Volunteer request not found." });
    }

    const parsed = JSON.parse(postRow.content || "{}");
    const newStatus = action === "accept" ? "accepted" : "declined";
    parsed.recipients = (parsed.recipients || []).map((r) =>
      String(r?.email || "").trim().toLowerCase() === cleanEmail
        ? { ...r, status: newStatus, responded_at: new Date().toISOString() }
        : r
    );

    await supabaseAdmin
      .from("posts")
      .update({ content: JSON.stringify(parsed) })
      .eq("id", postRow.id);

    let updatedVolunteer = null;
    if (action === "accept") {
      updatedVolunteer = await VolunteerModel.updateAvailability(cleanEmail, {
        name: name || undefined,
        role: role === "alumni" ? "alumni" : "student",
        available_for_physical: true,
        base_district: parsed.district || "",
        covered_locations: parsed.applicantVillage || parsed.district || "",
      });

      // Also enroll the volunteer in any active offline event so Admin can immediately assign them
      try {
        const { EventModel } = require("../models/Event");
        const events = await EventModel.getAll();
        const offlineEvent = (events || []).find(
          (ev) => String(ev.mode || "").trim().toLowerCase() === "offline"
        );
        if (offlineEvent) {
          await EventModel.recordResponse(offlineEvent.id, {
            email: cleanEmail,
            name: updatedVolunteer?.name || name || cleanEmail,
            role: role === "alumni" ? "alumni" : "student",
            action: "accept",
          });
        }
      } catch (evErr) {
        console.warn("Auto-enroll offline event warning:", evErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message:
        action === "accept"
          ? `Thank you! You are now available for Physical Verification in ${parsed.district}.`
          : "Request declined.",
      data: {
        id: postRow.id,
        status: newStatus,
        volunteer: updatedVolunteer,
      },
    });
  } catch (err) {
    console.error("respondToDistrictVolunteerRequest error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error responding to volunteer request",
    });
  }
}

module.exports = {
  registerVolunteer,
  getRegisteredVolunteers,
  checkVolunteerStatus,
  updateVolunteerAvailability,
  requestDistrictVolunteers,
  getVolunteerRequestsForUser,
  respondToDistrictVolunteerRequest,
};
