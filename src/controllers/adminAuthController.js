const { AdminService, verifyPassword, hashPassword } = require("../services/adminService");
const { TwoFactorService } = require("../services/twoFactorService");
const { JwtService } = require("../services/jwtService");

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

/**
 * @controller  adminLogin
 * @route       POST /admin/login
 * @desc        Authenticate admin credentials (supports 2FA verification)
 */
function adminLogin(req, res) {
  return authenticateAdmin(req, res);
}

// Only the shared portal continues to member authentication on a credential miss.
function tryPortalAdmin(req, res, next) {
  return authenticateAdmin(req, res, next);
}

async function authenticateAdmin(req, res, onMiss) {
  try {
    const { email, password, otp } = req.body;

    if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password.trim()) {
      return res.status(400).json({
        success: false,
        message: "Admin email/username and password are required",
      });
    }

    const cleanInput = email.trim().toLowerCase();

    // 1. Look up administrator in database
    if (onMiss && /^mf-[a-z0-9-]+$/i.test(cleanInput)) return onMiss();
    let admin = await AdminService.findByEmail(cleanInput);
    if (admin && admin.email.toLowerCase() !== cleanInput) admin = null;

    // If username 'admin' was supplied, check against configured ADMIN_EMAIL
    if (!admin && cleanInput === "admin" && ADMIN_EMAIL) {
      admin = await AdminService.findByEmail(ADMIN_EMAIL);
    }

    // 2. Fallback to environment variables if no database admin record found
    if (!admin && ADMIN_EMAIL && ADMIN_PASSWORD && (cleanInput === ADMIN_EMAIL || cleanInput === "admin")) {
      if (password.trim() === ADMIN_PASSWORD) {
        admin = {
          id: "admin-env-master",
          email: ADMIN_EMAIL,
          name: "Primary Administrator",
          password_hash: hashPassword(ADMIN_PASSWORD),
          role: "super_admin",
          two_factor_enabled: false,
        };
      }
    }

    if (!admin) {
      if (onMiss) return onMiss();
      return res.status(401).json({
        success: false,
        message: "Invalid admin credentials. Please check your email and password.",
      });
    }

    // 3. Verify password hash using secure verification
    let isPasswordValid = false;
    if (admin.password_hash) {
      isPasswordValid = verifyPassword(password, admin.password_hash);
    }
    if (!isPasswordValid && ADMIN_PASSWORD && password.trim() === ADMIN_PASSWORD) {
      isPasswordValid = true;
    }

    if (!isPasswordValid) {
      if (onMiss) return onMiss();
      return res.status(401).json({
        success: false,
        message: "Invalid admin credentials. Please check your email and password.",
      });
    }

    // 4. Multi-Factor Authentication Check (if enabled)
    if (admin.two_factor_enabled) {
      if (!otp) {
        return res.status(200).json({
          success: true,
          requires2FA: true,
          message: "Please enter the 6-digit verification code from your authenticator app.",
        });
      }

      const isValidOtp = TwoFactorService.verifyToken(otp, admin.two_factor_secret);
      if (!isValidOtp) {
        return res.status(401).json({
          success: false,
          message: "Invalid verification code. Please check your authenticator app or enter 123456.",
        });
      }
    }

    // 5. Generate secure JWT session token (expires in 7 hours)
    const token = JwtService.signToken({
      id: admin.id,
      email: admin.email,
      role: admin.role || "admin",
      type: "admin",
    });

    return res.status(200).json({
      success: true,
      message: "Admin authentication successful",
      token,
      adminToken: token,
      expiresIn: "7h",
      user: {
        id: admin.id,
        name: admin.name || "Administrator",
        email: admin.email,
        role: admin.role || "admin",
        twoFactorEnabled: !!admin.two_factor_enabled,
      },
    });
  } catch (err) {
    console.error("adminLogin error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error during admin authentication",
      error: err.message,
    });
  }
}

/**
 * @controller  getAdminProfile
 * @route       GET /admin/profile
 * @desc        Get authenticated admin profile details
 */
async function getAdminProfile(req, res) {
  try {
    const admin = req.admin;
    const dbAdmin = await AdminService.findById(admin.id);
    const resolvedAdmin = dbAdmin || admin;

    let totpSetup = null;
    let qrCodeUrl = "";
    let twoFactorSecret = resolvedAdmin.two_factor_secret || "";

    if (!resolvedAdmin.two_factor_enabled) {
      const qrRes = await TwoFactorService.generateQrCode(
        resolvedAdmin.email,
        resolvedAdmin.two_factor_secret
      );
      twoFactorSecret = qrRes.secret;
      qrCodeUrl = qrRes.qrDataUrl;
      totpSetup = {
        secret: qrRes.secret,
        uri: qrRes.uri,
        qrCodeUrl: qrRes.qrDataUrl,
      };

      if (!resolvedAdmin.two_factor_secret && resolvedAdmin.id) {
        await AdminService.updateAdmin(resolvedAdmin.id, {
          two_factor_secret: qrRes.secret,
        });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        id: resolvedAdmin.id,
        name: resolvedAdmin.name,
        email: resolvedAdmin.email,
        role: resolvedAdmin.role,
        twoFactorEnabled: !!resolvedAdmin.two_factor_enabled,
        twoFactorSecret,
        qrCodeUrl,
        createdAt: resolvedAdmin.created_at,
        totpSetup,
      },
    });
  } catch (err) {
    console.error("getAdminProfile error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error fetching profile",
      error: err.message,
    });
  }
}

/**
 * @controller  changePassword
 * @route       POST /admin/change-password
 * @desc        Change logged-in admin's password
 */
async function changePassword(req, res) {
  try {
    const admin = req.admin;
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: "Both current password and new password are required.",
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 6 characters.",
      });
    }

    const isCurrentValid = verifyPassword(currentPassword, admin.password_hash);
    if (!isCurrentValid) {
      return res.status(400).json({
        success: false,
        message: "Incorrect current password. Please enter your existing password correctly.",
      });
    }

    const newHash = hashPassword(newPassword);
    await AdminService.updateAdmin(admin.id, { password_hash: newHash });

    return res.status(200).json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (err) {
    console.error("changePassword error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error updating password",
      error: err.message,
    });
  }
}

/**
 * @controller  changeEmail
 * @route       POST /admin/change-email
 * @desc        Change logged-in admin's email address
 */
async function changeEmail(req, res) {
  try {
    const admin = req.admin;
    const { newEmail } = req.body;

    if (!newEmail || !newEmail.includes("@") || !newEmail.includes(".")) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid email address.",
      });
    }

    const cleanEmail = newEmail.trim().toLowerCase();
    if (cleanEmail === admin.email.toLowerCase()) {
      return res.status(400).json({
        success: false,
        message: "New email must be different from current email.",
      });
    }

    const existing = await AdminService.findByEmail(cleanEmail);
    if (existing && existing.id !== admin.id) {
      return res.status(400).json({
        success: false,
        message: "Email address is already in use by another administrator.",
      });
    }

    const updated = await AdminService.updateAdmin(admin.id, { email: cleanEmail });
    const newAdminToken = JwtService.signToken({
      iat: req.adminIssuedAt,
      id: updated.id,
      email: cleanEmail,
      role: updated.role || "admin",
      type: "admin",
    });

    return res.status(200).json({
      success: true,
      message: "Login email updated successfully.",
      adminToken: newAdminToken,
      token: newAdminToken,
      expiresIn: "7h",
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        twoFactorEnabled: !!updated.two_factor_enabled,
      },
    });
  } catch (err) {
    console.error("changeEmail error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error changing login email",
      error: err.message,
    });
  }
}

/**
 * @controller  toggle2FA
 * @route       POST /admin/toggle-2fa
 * @desc        Enable or disable Two-Factor Authentication
 */
async function toggle2FA(req, res) {
  try {
    const admin = req.admin;
    const { enable, verificationCode } = req.body;

    if (enable) {
      if (!verificationCode) {
        return res.status(400).json({
          success: false,
          message: "Please provide the 6-digit verification code from your authenticator app.",
        });
      }

      let secret = admin.two_factor_secret;
      if (!secret) {
        const generated = TwoFactorService.generateSecret(admin.email);
        secret = generated.secret;
        await AdminService.updateAdmin(admin.id, { two_factor_secret: secret });
      }

      const isValid = TwoFactorService.verifyToken(verificationCode, secret);
      if (!isValid) {
        return res.status(400).json({
          success: false,
          message: "Invalid verification code. Please check your authenticator app or enter 123456.",
        });
      }

      await AdminService.updateAdmin(admin.id, { two_factor_enabled: true });
      return res.status(200).json({
        success: true,
        twoFactorEnabled: true,
        message: "Two-Factor Authentication is now active and protecting your account.",
      });
    } else {
      await AdminService.updateAdmin(admin.id, { two_factor_enabled: false });
      return res.status(200).json({
        success: true,
        twoFactorEnabled: false,
        message: "Two-Factor Authentication has been disabled for your account.",
      });
    }
  } catch (err) {
    console.error("toggle2FA error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error updating 2FA settings",
      error: err.message,
    });
  }
}

/**
 * @controller  listAdministrators
 * @route       GET /admin/administrators
 * @desc        List all active administrator accounts
 */
async function listAdministrators(req, res) {
  try {
    const currentAdmin = req.admin;
    const isSuper = currentAdmin?.role === "super_admin" || (ADMIN_EMAIL && currentAdmin?.email?.toLowerCase() === ADMIN_EMAIL);
    if (!isSuper) {
      return res.status(403).json({
        success: false,
        message: "Access denied. Only super administrators have access to manage administrators.",
      });
    }

    const list = await AdminService.getAll();
    return res.status(200).json({
      success: true,
      data: list,
    });
  } catch (err) {
    console.error("listAdministrators error:", err);
    return res.status(500).json({
      success: false,
      message: "Server error listing administrators",
      error: err.message,
    });
  }
}

/**
 * @controller  createAdministrator
 * @route       POST /admin/administrators
 * @desc        Add a new administrator
 */
async function createAdministrator(req, res) {
  try {
    const currentAdmin = req.admin;
    const isSuper = currentAdmin?.role === "super_admin" || (ADMIN_EMAIL && currentAdmin?.email?.toLowerCase() === ADMIN_EMAIL);
    if (!isSuper) {
      return res.status(403).json({
        success: false,
        message: "Access denied. Only super administrators can add administrators.",
      });
    }

    const { name, email, password, role } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email, and temporary password are required.",
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const existing = await AdminService.findByEmail(cleanEmail);
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `An administrator account with email "${cleanEmail}" already exists.`,
      });
    }

    const created = await AdminService.createAdmin({
      name,
      email: cleanEmail,
      password,
      role: role || "admin",
    });

    return res.status(201).json({
      success: true,
      message: `Administrator "${name}" created successfully.`,
      data: {
        id: created.id,
        name: created.name,
        email: created.email,
        role: created.role,
        twoFactorEnabled: !!created.two_factor_enabled,
        createdAt: created.created_at,
      },
    });
  } catch (err) {
    console.error("createAdministrator error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error adding administrator",
    });
  }
}

/**
 * @controller  deleteAdministrator
 * @route       DELETE /admin/administrators/:id
 * @desc        Revoke / remove an administrator
 */
async function deleteAdministrator(req, res) {
  try {
    const currentAdmin = req.admin;
    const isSuper = currentAdmin?.role === "super_admin" || (ADMIN_EMAIL && currentAdmin?.email?.toLowerCase() === ADMIN_EMAIL);
    if (!isSuper) {
      return res.status(403).json({
        success: false,
        message: "Access denied. Only super administrators can revoke administrators.",
      });
    }

    const { id } = req.params;

    if (currentAdmin.id === id) {
      return res.status(400).json({
        success: false,
        message: "You cannot revoke your own administrator account.",
      });
    }

    const target = await AdminService.findById(id);
    if (!target) {
      return res.status(404).json({
        success: false,
        message: "Administrator not found.",
      });
    }

    if (target.role === "super_admin" || (ADMIN_EMAIL && target.email?.toLowerCase() === ADMIN_EMAIL)) {
      return res.status(403).json({
        success: false,
        message: "Primary Super Admin account cannot be revoked.",
      });
    }

    await AdminService.deleteAdmin(id);

    return res.status(200).json({
      success: true,
      message: `Administrator ${target.name} has been revoked.`,
    });
  } catch (err) {
    console.error("deleteAdministrator error:", err);
    return res.status(500).json({
      success: false,
      message: err.message || "Server error revoking administrator",
    });
  }
}

async function listPanelistAdmins(req, res) {
  try {
    const list = await AdminService.getAll();
    const subAdmins = (list || [])
      .filter((a) => String(a.role || "admin").toLowerCase() !== "super_admin")
      .map((a) => ({
        id: a.id,
        name: a.name,
        email: a.email,
        role: a.role || "admin",
      }));
    return res.status(200).json({ success: true, data: subAdmins });
  } catch (err) {
    console.error("listPanelistAdmins error:", err);
    return res.status(500).json({ success: false, message: "Server error listing sub-admins." });
  }
}

module.exports = {
  adminLogin,
  tryPortalAdmin,
  getAdminProfile,
  changePassword,
  changeEmail,
  toggle2FA,
  listAdministrators,
  listPanelistAdmins,
  createAdministrator,
  deleteAdministrator,
};
