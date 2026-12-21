const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");
const { supabase, supabaseAdmin } = require("../src/config/supabase");
const { AdminService, hashPassword } = require("../src/services/adminService");
const { TwoFactorService } = require("../src/services/twoFactorService");
const { ApplicationModel } = require("../src/models/Application");

test("shared portal selects the authenticated role and isolates admin sessions", async t => {
  const admin = {
    id: "staff", email: "staff@example.test", role: "super_admin",
    password_hash: hashPassword("test-password"), two_factor_enabled: true,
  };
  t.mock.method(AdminService, "findByEmail", async email => email === admin.email ? admin : null);
  t.mock.method(AdminService, "findById", async id => id === admin.id ? admin : null);
  t.mock.method(TwoFactorService, "verifyToken", otp => otp === "456789");
  t.mock.method(ApplicationModel, "findByUserId", async () => null);
  t.mock.method(ApplicationModel, "findById", async () => ({ user_id: "student" }));
  t.mock.method(supabaseAdmin.auth.admin, "getUserById", async id => ({
    data: { user: { id, email: id + "@example.test", app_metadata: { role: id } } },
  }));
  t.mock.method(supabase.auth, "signInWithPassword", async ({ email, password }) => {
    const id = email.split("@")[0];
    if (password !== "test-password" || id === "staff") return { error: { message: "Invalid login" } };
    return { data: { user: { id, email, app_metadata: { role: id } } } };
  });

  const app = express();
  app.use(express.json());
  app.use("/auth", require("../src/routes/authRoutes"));
  app.use("/admin", require("../src/routes/adminRoutes"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  async function login(email, otp, password = "test-password", path = "/auth/portal-login") {
    const response = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, otp }),
    });
    return response.json();
  }
  const session = token => fetch(base + "/admin/session", {
    headers: { Authorization: "Bearer " + token },
  });
  assert.equal((await login(admin.email)).requires2FA, true);
  assert.equal((await login(admin.email, "111111")).success, false);
  const staff = await login(admin.email, "456789");
  assert.equal((await (await session(staff.adminToken)).json()).role, "admin");
  for (const role of ["student", "alumni"]) {
    const member = await login(role + "@example.test");
    assert.equal(member.memberRole, role);
    assert.equal((await session(member.session.access_token)).status, 401);
  }
  assert.equal((await login("MF-SCH-123")).memberRole, "student");
  assert.equal((await login("applicant@example.test")).success, false);
  assert.equal((await login("student@example.test", null, "wrong")).success, false);
  assert.equal((await login("student@example.test", null, undefined, "/auth/member-login")).memberRole, "student");
  assert.ok((await login(admin.email, "456789", undefined, "/admin/login")).adminToken);
});
