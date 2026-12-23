const nodemailer = require("nodemailer");

/**
 * Service to dispatch email notifications using Resend SMTP or configured SMTP
 */
class EmailService {
  static async sendSignupCode(email, code) {
    const message = {
      from: process.env.FROM_EMAIL || "info@maatram.tech",
      subject: "Verify your Maatram application portal email",
      html: `<div style="background:#fff;color:#161616;padding:24px 12px;font-family:Arial,sans-serif">
        <table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;border:1px solid #ddd;border-top:5px solid #fabb05">
          <tr><td style="padding:28px 24px 0;font-size:15px;font-weight:bold">Maatram Foundation</td></tr>
          <tr><td style="padding:24px"><h1 style="margin:0 0 12px;font-size:24px">Verify your email</h1>
            <p style="margin:0 0 20px;line-height:1.5">Enter this code on the student registration page to create your application portal account.</p>
            <div style="background:#fff6d5;padding:18px;text-align:center;font:bold 32px monospace;letter-spacing:5px">${code}</div>
            <p style="margin:16px 0 0;font-size:14px">Registration expires 10 minutes after you start.</p>
          </td></tr>
          <tr><td style="border-top:1px solid #ddd;padding:16px 24px;font-size:13px">If you did not request this code, you can ignore this email.</td></tr>
        </table></div>`,
      text: "Enter " + code + " in the application portal to create your account. Registration expires 10 minutes after you start.",
    };
    const key = process.env.RESEND_API_KEY ||
      (process.env.SMTP_PASSWORD?.startsWith("re_") ? process.env.SMTP_PASSWORD : null);
    if (key) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ ...message, to: [email] }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok || !(await response.json()).id) throw new Error("Resend status " + response.status);
      return;
    }
    const transporter = this.getTransporter({ connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 10000 });
    if (!transporter) throw new Error("SMTP is not configured.");
    await transporter.sendMail({ ...message, to: { name: "", address: email } });
  }

  static async sendPostNotification(post) {
    const { supabaseAdmin } = require("../config/supabase");
    const { memberRole } = require("./membershipService");
    const transporter = this.getTransporter();
    if (!transporter) throw new Error("SMTP is not configured.");
    const addresses = new Set();
    const add = email => {
      const address = email?.trim().toLowerCase();
      if (address) addresses.add(address);
    };
    const size = 100;
    for (let page = 1; ; page++) {
      const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: size });
      if (error) throw error;
      if (!data.users.length) break;
      const apps = await supabaseAdmin.from("applications")
        .select("user_id,status,current_stage,application_number").in("user_id", data.users.map(u => u.id));
      if (apps.error) throw apps.error;
      const byUser = new Map(apps.data.map(app => [app.user_id, app]));
      for (const user of data.users) {
        if (memberRole(byUser.get(user.id), user.app_metadata?.role)) add(user.email);
      }
      if (data.users.length < size) break;
    }
    for (let offset = 0; ; offset += size) {
      const { data, error } = await supabaseAdmin.from("administrators")
        .select("email").order("id").range(offset, offset + size - 1);
      if (error) throw error;
      data.forEach(admin => add(admin.email));
      if (data.length < size) break;
    }
    let sent = 0;
    for (const email of addresses) {
      if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(email)) continue;
      try {
        const result = await transporter.sendMail({
          from: process.env.FROM_EMAIL || "info@maatram.tech",
          to: { name: "", address: email },
          subject: post.title,
          text: post.content,
        });
        if (result.accepted?.length) sent++;
      } catch (err) {
        console.warn("Post email failed:", err.message);
      }
    }
    return { sent, failed: addresses.size - sent };
  }

  static async sendViaResendOrSmtp({ to, subject, text, html, from }) {
    const sender = from || process.env.FROM_EMAIL || "info@maatram.tech";
    const recipients = (Array.isArray(to) ? to : [to])
      .map((addr) => (typeof addr === "string" ? addr.trim() : addr?.address?.trim()))
      .filter((addr) => addr && /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(addr));
    if (!recipients.length) throw new Error("No valid recipient email address.");

    const key =
      process.env.RESEND_API_KEY ||
      (process.env.SMTP_PASSWORD?.startsWith("re_") ? process.env.SMTP_PASSWORD : null);

    if (key) {
      try {
        const payload = { from: sender, to: recipients, subject, text };
        if (html) payload.html = html;
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        });
        const body = await response.json().catch(() => ({}));
        if (response.ok && body.id) {
          return { method: "resend_api", id: body.id };
        }
        console.warn(`Resend API error (${response.status}):`, body?.message || body);
      } catch (apiErr) {
        console.warn("Resend API request failed, falling back to SMTP:", apiErr.message);
      }
    }

    const transporter = this.getTransporter({
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 10000,
    });
    if (!transporter) throw new Error("Email service is not configured (missing RESEND_API_KEY / SMTP_PASSWORD).");
    const info = await transporter.sendMail({
      from: sender,
      to: recipients.length === 1 ? { name: "", address: recipients[0] } : recipients,
      subject,
      text,
      ...(html ? { html } : {}),
    });
    return { method: "smtp", messageId: info.messageId };
  }

  /**
   * Notify an assigned volunteer or interview panelist with the student's basic details only.
   * Covers all phases: Televerification, Physical Verification, Video Call Interview, etc.
   */
  static async sendVolunteerAssignmentEmail({
    toEmail,
    volunteerName = "Volunteer",
    phaseLabel = "Televerification",
    roleLabel = "Volunteer",
    eventTitle = "",
    meetLink = "",
    meetTime = "",
    student = {},
  }) {
    const recipient = String(toEmail || "").trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(recipient)) {
      throw new Error("Valid volunteer email is required.");
    }

    const portalUrl = process.env.STUDENT_PORTAL_URL || process.env.ADMIN_PORTAL_URL || "https://www.maatramites.tech";
    const appNumber = student.application_number || student.applicationNumber || "—";
    const studentName = student.full_name || student.fullName || "Applicant";
    const phone = student.mobile_number || student.mobileNumber || "—";
    const location = [student.village_town || student.villageTown, student.district].filter(Boolean).join(", ") || "—";
    const degree = [student.preferred_degree || student.preferredDegree, student.preferred_branch || student.preferredBranch]
      .filter(Boolean)
      .join(" — ") || "—";

    const subject = `[Maatram] New ${phaseLabel} Assignment — ${appNumber} (${studentName})`;
    const extraLines = [];
    if (eventTitle) extraLines.push(`Event: ${eventTitle}`);
    if (meetLink) extraLines.push(`Google Meet Link: ${meetLink}`);
    if (meetTime) extraLines.push(`Scheduled Time: ${meetTime}`);

    const text = [
      `Dear ${volunteerName},`,
      `You have been assigned a new student application for ${phaseLabel} (${roleLabel}).`,
      [
        `Application Number: ${appNumber}`,
        `Student Name: ${studentName}`,
        `Mobile Number: ${phone}`,
        `Location: ${location}`,
        `Preferred Course: ${degree}`,
        ...extraLines,
      ].join("\n"),
      `Please sign in to the Maatram portal to view details and submit your feedback: ${portalUrl}`,
      "Note: Only basic student details are shared in this email for privacy. Thank you for volunteering with Maatram Foundation.",
    ].join("\n\n");

    const row = (label, value) =>
      `<tr><td style="padding:8px 10px;border-bottom:1px solid #eee;color:#555;font-size:13px;width:42%"><strong>${label}</strong></td>` +
      `<td style="padding:8px 10px;border-bottom:1px solid #eee;color:#111;font-size:13px">${value}</td></tr>`;

    const html = `<div style="background:#fff;color:#161616;padding:24px 12px;font-family:Arial,sans-serif">
      <table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;border:1px solid #ddd;border-top:5px solid #fabb05">
        <tr><td style="padding:22px 24px 0;font-size:15px;font-weight:bold">Maatram Foundation</td></tr>
        <tr><td style="padding:18px 24px 24px">
          <h1 style="margin:0 0 10px;font-size:20px">New ${phaseLabel} Assignment</h1>
          <p style="margin:0 0 12px;font-size:14px;line-height:1.5">Dear <strong>${volunteerName}</strong>,</p>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.5">You have been assigned to a student application for <strong>${phaseLabel}</strong> (${roleLabel}). Below are the student&rsquo;s basic details:</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:6px;margin-bottom:16px">
            ${row("Application No.", `<span style="font-family:monospace">${appNumber}</span>`)}
            ${row("Student Name", studentName)}
            ${row("Mobile Number", phone)}
            ${row("Location", location)}
            ${row("Preferred Course", degree)}
            ${eventTitle ? row("Event", eventTitle) : ""}
            ${meetLink ? row("Google Meet", `<a href="${meetLink}" style="color:#1d4ed8">Join Meeting</a>`) : ""}
            ${meetTime ? row("Scheduled Time", meetTime) : ""}
          </table>
          <p style="margin:0 0 14px;font-size:13px;line-height:1.5">
            Please <a href="${portalUrl}" style="color:#111;font-weight:bold">sign in to the Maatram portal</a> to proceed and submit your feedback.
          </p>
          <p style="margin:0;font-size:12px;color:#666">For student privacy, only basic contact and course details are included in this email.</p>
        </td></tr>
      </table></div>`;

    const result = await this.sendViaResendOrSmtp({ to: recipient, subject, text, html });
    console.log(`✅ ${phaseLabel} assignment email sent to ${recipient} (${result.method})`);
    return { success: true, ...result };
  }

  static async notifyAdmissions(app) {
    const to = process.env.ADMIN_EMAIL;
    if (!to) throw new Error("Admissions email (ADMIN_EMAIL) is not configured.");
    const origin = process.env.STUDENT_PORTAL_URL || process.env.ADMIN_PORTAL_URL || "http://localhost:3001";
    const link = new URL("/admin/applications", origin);
    link.searchParams.set("applicantId", app.id);
    const result = await this.sendViaResendOrSmtp({
      to,
      subject: `Application submitted: ${app.application_number}`,
      text: [
        `New admission application from ${app.full_name}.`,
        `Application number: ${app.application_number}`,
        `Preferred degree: ${app.preferred_degree || "Unspecified"}`,
        `Review submitted form: ${link.href}`,
      ].join("\n"),
    });
    console.log(`✅ Admissions notification sent to ${to} (${result.method})`);
    return result;
  }

  static async sendApplicationReceipt(app, accountEmail) {
    const address = (accountEmail || app.email || "").trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address)) throw new Error("Applicant email unavailable.");
    const greeting = app.full_name ? `Dear ${app.full_name},` : "Dear applicant,";
    const result = await this.sendViaResendOrSmtp({
      to: address,
      subject: "Maatram Foundation received your application",
      text: [
        greeting,
        `We’ve received your application for education support. Your application number is ${app.application_number}.`,
        "Our admissions team will review your application and contact you about the next steps. Please keep your application number for reference.",
        "Maatram Foundation Admissions Team",
      ].join("\n\n"),
      html: `<div style="background:#fff;color:#161616;padding:24px 12px;font-family:Arial,sans-serif">
        <table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;border:1px solid #ddd;border-top:5px solid #fabb05">
          <tr><td style="padding:24px 24px 0;font-size:15px;font-weight:bold">Maatram Foundation</td></tr>
          <tr><td style="padding:20px 24px 24px">
            <h1 style="margin:0 0 12px;font-size:22px">Application Received</h1>
            <p style="margin:0 0 12px;line-height:1.6">${greeting}</p>
            <p style="margin:0 0 16px;line-height:1.6">We&rsquo;ve received your application for education support. Please keep your application number for future reference:</p>
            <div style="background:#fff6d5;border:1px solid #f5d36c;padding:14px;text-align:center;font:bold 20px monospace;letter-spacing:1px">${app.application_number}</div>
            <p style="margin:16px 0 0;line-height:1.6">Our admissions team will review your application and contact you about the next steps.</p>
            <p style="margin:16px 0 0;font-size:14px;color:#555">Maatram Foundation Admissions Team</p>
          </td></tr>
        </table></div>`,
    });
    console.log(`✅ Application receipt sent to ${address} (${result.method})`);
    return result;
  }

  static getTransporter(timeouts = {}) {
    const host = process.env.SMTP_HOST || "smtp.resend.com";
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    const user = process.env.SMTP_USER || "resend";
    const pass = process.env.SMTP_PASSWORD;

    if (!pass) {
      console.warn("⚠️ SMTP_PASSWORD not configured. Emails will only be simulated.");
      return null;
    }

    return nodemailer.createTransport({
      ...timeouts,
      host,
      port,
      secure: port === 465,
      auth: {
        user,
        pass,
      },
    });
  }

  /**
   * Broadcast new volunteer event notification to all registered volunteers
   * @param {Object} event - Event record
   * @param {Array} volunteers - List of volunteer records
   */
  static async sendEventNotificationToVolunteers(event, volunteers = []) {
    let sentCount = 0;
    if (volunteers.length) {
      const transporter = this.getTransporter();
      if (!transporter) throw new Error("Event email is not configured.");
      const remote = event.mode === "remote";
      const details = [
        event.title, event.description, remote ? "Remote event" : "Offline event",
        remote ? `Duration: ${event.duration}` : `Date: ${event.event_date} | Time: ${event.event_time || "TBD"} | Location: ${event.location}`,
        `Task: ${event.task_to_complete || "General volunteering"}`,
        `Student volunteers needed: ${event.student_volunteers_needed}`,
        `Alumni volunteers needed: ${event.alumni_volunteers_needed}`,
        `Eligible student years: ${event.eligible_years.join(", ")}`,
        "Sign in to your Student or Alumni portal to respond.",
      ].filter(Boolean).join("\n");
      for (const { email } of volunteers) {
        if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(email)) continue;
        try {
          const result = await transporter.sendMail({
            from: { name: process.env.FROM_NAME || "Maatram Foundation", address: process.env.FROM_EMAIL || "info@maatram.tech" },
            to: { address: email, name: "" },
            subject: `Volunteer event: ${event.title}`,
            text: details,
          });
          if (result.accepted?.length) sentCount++;
        } catch (err) {
          console.warn("Event notification failed:", err.message);
        }
      }
    }
    return { sentCount, failedCount: volunteers.length - sentCount };
  }

  /**
   * Send Password Reset OTP email
   * @param {string} toEmail - Recipient email
   * @param {string} otpCode - 6-digit OTP code
   * @param {string} userName - User display name
   */
  static async sendPasswordResetOtp(toEmail, otpCode, userName = "Scholar") {
    if (!toEmail) return { success: false, message: "Email required" };

    const fromEmail = process.env.FROM_EMAIL || "info@maatram.tech";
    const fromName = process.env.FROM_NAME || "Maatram Foundation";

    const emailSubject = `Your Maatram Account Password Reset Code: ${otpCode}`;
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 540px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 20px;">
          <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Maatram Foundation</h2>
          <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0;"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" style="vertical-align:middle"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"/></svg> Password Reset Request</p>
        </div>

        <p style="color: #334155; font-size: 14px; line-height: 1.6;">
          Hello <strong>${userName}</strong>,
        </p>
        <p style="color: #334155; font-size: 14px; line-height: 1.6;">
          We received a request to reset the password for your student/alumni account. Use the 6-digit verification code below to set a new password:
        </p>

        <div style="text-align: center; margin: 24px 0;">
          <div style="display: inline-block; background-color: #FEF3C7; border: 2px dashed #F59E0B; border-radius: 12px; padding: 14px 28px;">
            <span style="font-family: monospace; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #78350F;">
              ${otpCode}
            </span>
          </div>
          <p style="color: #94a3b8; font-size: 12px; margin-top: 8px;">Valid for 15 minutes</p>
        </div>

        <p style="color: #64748b; font-size: 12px; line-height: 1.5;">
          If you did not request this password reset, please ignore this email or reach out to your Maatram Foundation coordinator immediately.
        </p>
      </div>
    `;

    const transporter = EmailService.getTransporter();
    if (transporter) {
      try {
        await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: toEmail,
          subject: emailSubject,
          text: `Your password reset code is: ${otpCode}`,
          html: htmlContent,
        });
        console.log(`✅ Password reset OTP email dispatched to ${toEmail}`);
      } catch (err) {
        console.warn(`Could not dispatch email via SMTP to ${toEmail}:`, err.message);
      }
    }

    return { success: true };
  }

  /**
   * Send Application Rejection email to student via Resend
   * @param {Object} params
   * @param {string} params.toEmail - Student's recipient email
   * @param {string} [params.studentName] - Student's full name
   * @param {string} [params.applicationNumber] - Application Number (e.g. MF-2025-003)
   * @param {string} [params.rejectionReason] - Rejection remarks / note
   */
  static async sendApplicationRejectionEmail({
    toEmail,
    studentName = "Applicant",
    applicationNumber = "MF-2025-APP",
    rejectionReason = "",
  }) {
    if (!toEmail) {
      console.warn("⚠️ Cannot send rejection email: No recipient email provided.");
      return { success: false, message: "Recipient email required" };
    }

    const fromEmail = process.env.FROM_EMAIL || "info@maatram.tech";
    const fromName = (process.env.FROM_NAME || "Maatram Foundation").replace(/"/g, "");
    const emailSubject = "Your application rejected by maatram foundation";

    const reasonSection = rejectionReason
      ? `
        <div style="background-color: #fff1f2; border: 1px solid #fecdd3; border-radius: 10px; padding: 14px 18px; margin: 20px 0;">
          <p style="margin: 0; font-size: 13px; color: #9f1239; font-weight: bold;">Review Committee Remarks:</p>
          <p style="margin: 6px 0 0; font-size: 13px; color: #881337; line-height: 1.5;">${rejectionReason}</p>
        </div>
      `
      : "";

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px;">
        <div style="text-align: center; margin-bottom: 24px; border-bottom: 2px solid #0f172a; padding-bottom: 16px;">
          <h2 style="color: #0f172a; margin: 0 0 6px; font-size: 22px; font-weight: 800; letter-spacing: 0.5px;">MAATRAM FOUNDATION</h2>
          <p style="margin: 0; color: #475569; font-size: 13px; font-weight: bold;">Higher Education 100% Free Sponsorship Program</p>
        </div>

        <div style="padding: 18px 20px; background-color: #fef2f2; border-left: 5px solid #ef4444; border-radius: 10px; margin-bottom: 22px;">
          <h3 style="color: #991b1b; margin: 0 0 6px; font-size: 17px; font-weight: 800;">
            Application Status Notification
          </h3>
          <p style="color: #b91c1c; margin: 0; font-size: 15px; font-weight: bold; line-height: 1.5;">
            Your application rejected by maatram foundation.
          </p>
        </div>

        <p style="color: #334155; font-size: 14px; line-height: 1.6;">
          Dear <strong>${studentName}</strong>,
        </p>

        <p style="color: #334155; font-size: 14px; line-height: 1.6;">
          Thank you for applying to the <strong>Maatram Educational &amp; Charitable Trust</strong> Free Higher Education Sponsorship Program (Admission Track 2025–2026).
        </p>

        <p style="color: #334155; font-size: 14px; line-height: 1.6;">
          After careful consideration and review of your application (Application No: <strong style="font-family: monospace; color: #0f172a;">${applicationNumber}</strong>), we regret to inform you that <strong>your application rejected by maatram foundation</strong> and has not been shortlisted for the current academic year.
        </p>

        ${reasonSection}

        <p style="color: #64748b; font-size: 13px; line-height: 1.6;">
          Due to strict sponsorship quotas and high volume of eligible candidates across Tamil Nadu, our review committee must adhere strictly to verified academic and socio-economic priority criteria. We sincerely appreciate your efforts and wish you great success in all your future educational and career endeavors.
        </p>

        <div style="margin-top: 32px; padding-top: 20px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #94a3b8; text-align: center;">
          <p style="margin: 2px 0; font-weight: bold; color: #64748b;">Maatram Educational &amp; Charitable Trust</p>
          <p style="margin: 2px 0;">Chennai Central Office • info@maatram.tech</p>
          <p style="margin: 4px 0 0; color: #cbd5e1;">Sent to registered applicant: ${toEmail}</p>
        </div>
      </div>
    `;

    const textContent = `
Dear ${studentName},

Your application rejected by maatram foundation.

Application Number: ${applicationNumber}

Thank you for applying to the Maatram Foundation Higher Education Sponsorship Program. After verification by our admissions committee, your application was not shortlisted for sponsorship for the 2025-2026 academic year.

${rejectionReason ? `Remarks: ${rejectionReason}\n\n` : ""}We wish you success in your future higher education endeavors.

Maatram Educational & Charitable Trust
info@maatram.tech
    `.trim();

    try {
      const result = await EmailService.sendViaResendOrSmtp({
        from: fromEmail,
        to: toEmail,
        subject: emailSubject,
        text: textContent,
        html: htmlContent,
      });
      console.log(`✅ Rejection email sent to ${toEmail} (${result.method})`);
      return { success: true, ...result };
    } catch (err) {
      console.error(`❌ Failed to dispatch rejection email to ${toEmail}:`, err.message);
      return { success: false, error: err.message };
    }
  }

  static async sendDistrictVolunteerRequest({
    toEmail,
    toName,
    district,
    applicantName,
    applicantVillage,
    customMessage,
  }) {
    const fromEmail = process.env.FROM_EMAIL || "info@maatram.tech";
    const fromName = process.env.FROM_NAME || "Maatram Foundation";
    const portalUrl = process.env.STUDENT_PORTAL_URL || "http://localhost:3001";
    const emailSubject = `Urgent: Physical Verification Volunteer Needed in ${district} | Maatram Foundation`;
    const locationLine = applicantVillage ? `${applicantVillage}, ${district}` : district;
    const textContent = [
      `Dear ${toName || "Maatram Member"},`,
      "",
      `We need a volunteer for Physical Verification (home visit) in ${locationLine}${applicantName ? ` for applicant ${applicantName}` : ""}.`,
      customMessage ? `\nNote from Admin: ${customMessage}\n` : "",
      `If you are currently available in ${district}, please sign in to the Maatram Student & Alumni Portal (${portalUrl}), enroll in the Physical Verification event, and update your visit availability & location in the Volunteer tab.`,
      "",
      "Thank you for supporting Maatram Foundation!",
    ]
      .filter((line) => line !== undefined)
      .join("\n");

    const htmlContent = `<div style="background:#fff;color:#161616;padding:24px 12px;font-family:Arial,sans-serif">
      <table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;border:1px solid #ddd;border-top:5px solid #fabb05">
        <tr><td style="padding:24px 24px 0;font-size:15px;font-weight:bold">Maatram Foundation</td></tr>
        <tr><td style="padding:20px 24px">
          <h2 style="margin:0 0 12px;font-size:20px">Physical Verification Volunteer Request (${district})</h2>
          <p style="margin:0 0 12px;line-height:1.5">Dear <strong>${toName || "Maatram Member"}</strong>,</p>
          <p style="margin:0 0 12px;line-height:1.5">We currently need a volunteer for a <strong>Physical Verification home visit</strong> in <strong>${locationLine}</strong>${applicantName ? ` for applicant <strong>${applicantName}</strong>` : ""}.</p>
          ${customMessage ? `<div style="background:#fff6d5;border-left:4px solid #fabb05;padding:12px;margin:12px 0;font-size:13px">${customMessage}</div>` : ""}
          <p style="margin:12px 0 0;line-height:1.5">If you are available in <strong>${district}</strong>, please log in to the Student &amp; Alumni Portal, join the Physical Verification drive, and update your visit availability in the <strong>Volunteer</strong> tab.</p>
        </td></tr>
        <tr><td style="border-top:1px solid #ddd;padding:14px 24px;font-size:12px;color:#555">Maatram Educational &amp; Charitable Trust</td></tr>
      </table>
    </div>`;

    const resendApiKey =
      process.env.RESEND_API_KEY ||
      (process.env.SMTP_PASSWORD && process.env.SMTP_PASSWORD.startsWith("re_") ? process.env.SMTP_PASSWORD : null);

    if (resendApiKey && resendApiKey.startsWith("re_")) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: `"${fromName}" <${fromEmail}>`,
            to: [toEmail],
            subject: emailSubject,
            text: textContent,
            html: htmlContent,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (response.ok && result.id) {
          return { success: true, id: result.id, method: "resend_api" };
        }
      } catch (apiErr) {
        console.warn("District volunteer request Resend failed, trying SMTP:", apiErr.message);
      }
    }

    const transporter = EmailService.getTransporter();
    if (transporter) {
      try {
        const info = await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: toEmail,
          subject: emailSubject,
          text: textContent,
          html: htmlContent,
        });
        return { success: true, messageId: info.messageId, method: "smtp" };
      } catch (smtpErr) {
        console.warn("District volunteer request SMTP failed:", smtpErr.message);
        return { success: false, error: smtpErr.message };
      }
    }

    return { success: false, message: "No email transporter configured" };
  }

  static async sendMaatramCommunityWelcomeEmail({
    toEmail,
    studentName,
    applicationNumber,
    collegeName,
    department,
    collegeLocation,
    currentYear,
  }) {
    if (!toEmail) return { success: false, message: "Missing student email" };

    const fromEmail = process.env.FROM_EMAIL || process.env.SMTP_USER || "noreply@maatramfoundation.com";
    const fromName = process.env.FROM_NAME || "Maatram Educational & Charitable Trust";
    const portalUrl = process.env.STUDENT_PORTAL_URL || "https://maatramites.tech";
    const loginUrl = `${portalUrl.replace(/\/+$/, "")}/login`;
    const safeName = studentName || "Scholar";

    const emailSubject = `Welcome to the Maatram Community! (${applicationNumber || "Scholar Portal Access"})`;

    const textContent = [
      `Dear ${safeName},`,
      ``,
      `Congratulations! Your application (${applicationNumber || "Applicant"}) has been completed and closed. You are now officially part of the Maatram Community!`,
      ``,
      `Admitted Details:`,
      `- College: ${collegeName || "—"}`,
      `- Department: ${department || "—"}`,
      `- Location: ${collegeLocation || "—"}`,
      `- Year / Batch: ${currentYear || "1st Year"}`,
      ``,
      `Student & Alumni Portal Access:`,
      `- Portal URL: ${portalUrl}`,
      `- Login Page: ${loginUrl}`,
      `- Username / Email: ${toEmail}`,
      `- Password: Use the same password you created during your application.`,
      ``,
      `Welcome to the Maatram family!`,
      `Maatram Educational & Charitable Trust`,
    ].join("\n");

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; color: #111; max-width: 600px; margin: 0 auto; border: 1px solid #e5e5e5; border-radius: 10px; overflow: hidden;">
        <div style="background: #F7BC0F; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px; color: #000;">Welcome to the Maatram Community!</h2>
        </div>
        <div style="padding: 24px; line-height: 1.6; font-size: 14px;">
          <p>Dear <strong>${safeName}</strong>,</p>
          <p>Congratulations! Your application (<strong>${applicationNumber || "Maatram Scholar"}</strong>) has been closed and confirmed. <strong>You are now officially part of the Maatram Community!</strong></p>

          <div style="background: #f9f9f9; border: 1px solid #e5e5e5; border-radius: 8px; padding: 14px; margin: 16px 0;">
            <div style="font-weight: bold; margin-bottom: 6px;">Admission Details</div>
            <div><strong>College:</strong> ${collegeName || "—"}</div>
            <div><strong>Department:</strong> ${department || "—"}</div>
            <div><strong>Location:</strong> ${collegeLocation || "—"}</div>
            <div><strong>Year / Batch:</strong> ${currentYear || "1st Year"}</div>
          </div>

          <div style="background: #fffbeb; border: 1px solid #F7BC0F; border-radius: 8px; padding: 14px; margin: 16px 0;">
            <div style="font-weight: bold; margin-bottom: 6px;">Maatram Student &amp; Alumni Portal Login</div>
            <div><strong>Portal URL:</strong> <a href="${portalUrl}" style="color: #000;">${portalUrl}</a></div>
            <div><strong>Username / Email:</strong> ${toEmail}</div>
            <div><strong>Password:</strong> Use the <strong>same password</strong> you used during your application.</div>
          </div>

          <p style="margin-top: 20px;">
            <a href="${loginUrl}" style="display: inline-block; background: #000; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: bold; font-size: 13px;">
              Open Maatram Portal
            </a>
          </p>
          <p style="color: #555; font-size: 12px; margin-top: 20px;">Warm regards,<br/>Maatram Educational &amp; Charitable Trust</p>
        </div>
      </div>
    `;

    const resendApiKey =
      process.env.RESEND_API_KEY ||
      (process.env.SMTP_PASSWORD && process.env.SMTP_PASSWORD.startsWith("re_") ? process.env.SMTP_PASSWORD : null);

    if (resendApiKey && resendApiKey.startsWith("re_")) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: `"${fromName}" <${fromEmail}>`,
            to: [toEmail],
            subject: emailSubject,
            text: textContent,
            html: htmlContent,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (response.ok && result.id) {
          return { success: true, id: result.id, method: "resend_api" };
        }
      } catch (apiErr) {
        console.warn("Community welcome Resend failed, trying SMTP:", apiErr.message);
      }
    }

    const transporter = EmailService.getTransporter();
    if (transporter) {
      try {
        const info = await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: toEmail,
          subject: emailSubject,
          text: textContent,
          html: htmlContent,
        });
        return { success: true, messageId: info.messageId, method: "smtp" };
      } catch (smtpErr) {
        console.warn("Community welcome SMTP failed:", smtpErr.message);
        return { success: false, error: smtpErr.message };
      }
    }

    return { success: false, message: "No email transporter configured" };
  }

  static async _deliverEmail({ toEmail, subject, textContent, htmlContent }) {
    if (!toEmail) return { success: false, message: "Missing recipient email" };
    const fromEmail = process.env.FROM_EMAIL || process.env.SMTP_USER || "noreply@maatramfoundation.com";
    const fromName = process.env.FROM_NAME || "Maatram Educational & Charitable Trust";
    const resendKey = process.env.RESEND_API_KEY;

    if (resendKey) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: `${fromName} <${fromEmail}>`,
            to: Array.isArray(toEmail) ? toEmail : [toEmail],
            subject,
            text: textContent,
            html: htmlContent,
          }),
          signal: AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (response.ok && result.id) {
          return { success: true, id: result.id, method: "resend_api" };
        }
      } catch (apiErr) {
        console.warn("Anchor email Resend failed, trying SMTP:", apiErr.message);
      }
    }

    const transporter = EmailService.getTransporter();
    if (transporter) {
      try {
        const info = await transporter.sendMail({
          from: `"${fromName}" <${fromEmail}>`,
          to: toEmail,
          subject,
          text: textContent,
          html: htmlContent,
        });
        return { success: true, messageId: info.messageId, method: "smtp" };
      } catch (smtpErr) {
        console.warn("Anchor email SMTP failed:", smtpErr.message);
        return { success: false, error: smtpErr.message };
      }
    }
    return { success: false, message: "No email transporter configured" };
  }

  static async sendAnchorGroupCreatedEmail({ toEmail, studentName, anchorName, groupName, collegeName }) {
    const safeName = studentName || "Scholar";
    const subject = `Your Anchor ${anchorName} created a group for you (${groupName})`;
    const portalUrl = process.env.STUDENT_PORTAL_URL || "https://maatramites.tech";
    const textContent = [
      `Dear ${safeName},`,
      ``,
      `Your Anchor ${anchorName} has created a group "${groupName}" for you (${collegeName || "Maatram Scholar"}).`,
      `You have been automatically added to this group along with the Maatram Admin.`,
      ``,
      `Check your Student Portal (${portalUrl}) for upcoming monthly Anchor Meet links and updates.`,
      ``,
      `Best regards,`,
      `Maatram Educational & Charitable Trust`,
    ].join("\n");

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; color: #111; max-width: 600px; margin: 0 auto; border: 1px solid #e5e5e5; border-radius: 10px; overflow: hidden;">
        <div style="background: #F7BC0F; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px; color: #000;">New Anchor Group Created</h2>
        </div>
        <div style="padding: 24px; line-height: 1.6; font-size: 14px;">
          <p>Dear <strong>${safeName}</strong>,</p>
          <p>Your Anchor <strong>${anchorName}</strong> has created a group <strong>${groupName}</strong> for you${collegeName ? ` (${collegeName})` : ""}.</p>
          <p>You have been automatically added to this group along with the Maatram Admin.</p>
          <p>Please log in to your Student Portal (<a href="${portalUrl}" style="color: #000; font-weight: bold;">${portalUrl}</a>) to view group updates and upcoming monthly Anchor Meets.</p>
        </div>
      </div>
    `;
    return EmailService._deliverEmail({ toEmail, subject, textContent, htmlContent });
  }

  static async sendAnchorMeetScheduledEmail({ toEmail, studentName, anchorName, groupName, collegeName, meetTitle, meetLink, startAt, endAt }) {
    const safeName = studentName || "Scholar";
    const subject = `Monthly Anchor Meet Scheduled: ${meetTitle} (${groupName})`;
    const portalUrl = process.env.STUDENT_PORTAL_URL || "https://maatramites.tech";
    const startText = startAt ? new Date(startAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "";
    const endText = endAt ? new Date(endAt).toLocaleTimeString("en-IN", { timeStyle: "short" }) : "";
    const textContent = [
      `Dear ${safeName},`,
      ``,
      `Your Anchor ${anchorName} has scheduled a mandatory monthly Anchor Meet for "${groupName}"${collegeName ? ` (${collegeName})` : ""}.`,
      ``,
      `Meeting: ${meetTitle}`,
      `Timing: ${startText}${endText ? ` – ${endText}` : ""}`,
      `Google Meet Link: ${meetLink}`,
      ``,
      `This link is also available in your Student Portal (${portalUrl}).`,
      ``,
      `Best regards,`,
      `Maatram Educational & Charitable Trust`,
    ].join("\n");

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; color: #111; max-width: 600px; margin: 0 auto; border: 1px solid #e5e5e5; border-radius: 10px; overflow: hidden;">
        <div style="background: #F7BC0F; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px; color: #000;">Monthly Anchor Meet Scheduled</h2>
        </div>
        <div style="padding: 24px; line-height: 1.6; font-size: 14px;">
          <p>Dear <strong>${safeName}</strong>,</p>
          <p>Your Anchor <strong>${anchorName}</strong> has scheduled a monthly meet for group <strong>${groupName}</strong>${collegeName ? ` (${collegeName})` : ""}.</p>
          <div style="background: #f9f9f9; border: 1px solid #e5e5e5; border-radius: 8px; padding: 14px; margin: 16px 0;">
            <div><strong>Topic:</strong> ${meetTitle}</div>
            <div><strong>Timing:</strong> ${startText}${endText ? ` – ${endText}` : ""}</div>
            <div style="margin-top: 10px;">
              <a href="${meetLink}" style="display: inline-block; background: #000; color: #F7BC0F; text-decoration: none; font-weight: bold; padding: 10px 16px; border-radius: 6px;">Join Google Meet</a>
            </div>
          </div>
          <p style="font-size: 12px; color: #555;">You can also access this link anytime in your Student Portal (${portalUrl}).</p>
        </div>
      </div>
    `;
    return EmailService._deliverEmail({ toEmail, subject, textContent, htmlContent });
  }
}

module.exports = { EmailService };
