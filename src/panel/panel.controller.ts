import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { AuthService } from "../auth/auth.service.js";
import type { RequestWithUser } from "../auth/auth.guard.js";
import { MigrationService } from "../migration/migration.service.js";
import { resumoDaFixture } from "../landing.js";
import { textos, rotuloStatus } from "../textos.js";

function parseIntOr(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const loginHits = new Map<string, { count: number; resetAt: number }>();
function checkLoginRateLimit(ip: string): boolean {
  const limit = Number(process.env.LOGIN_RATE_LIMIT ?? 20);
  const windowMs = Number(process.env.LOGIN_RATE_WINDOW_MS ?? 60_000);
  const now = Date.now();
  const cur = loginHits.get(ip);
  if (!cur || cur.resetAt <= now) { loginHits.set(ip, { count: 1, resetAt: now + windowMs }); return true; }
  cur.count += 1;
  return cur.count <= limit;
}

function baseContext(req: RequestWithUser) {
  return { t: textos, user: req.user ?? null, path: req.path, rotuloStatus };
}

function landingContext() {
  const pontes = resumoDaFixture().map((p) => ({ ...p, pct: p.lidas === 0 ? 100 : Math.round((p.gravadas / p.lidas) * 100) }));
  const totais = pontes.reduce(
    (a, p) => ({ lidas: a.lidas + p.lidas, gravadas: a.gravadas + p.gravadas, rejeitadas: a.rejeitadas + p.rejeitadas, alertas: a.alertas + p.alertas }),
    { lidas: 0, gravadas: 0, rejeitadas: 0, alertas: 0 },
  );
  return { description: textos.landing.descricaoMeta, pontes, totais };
}

function enrichRun<T extends { id: string; status: string; startedAt: Date | string }>(run: T, index: number) {
  return { ...run, runLabel: `Execução nº ${index}`, statusLabel: rotuloStatus(run.status) };
}

@Controller()
export class PanelController {
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(MigrationService) private readonly svc: MigrationService) {}

  @Get("/login")
  loginPage(@Req() req: RequestWithUser, @Res() res: Response) {
    if (req.cookies?.travessia_session && this.auth.readSessionToken(req.cookies.travessia_session)) {
      return res.redirect("/");
    }
    return res.render("login", { ...baseContext(req), error: null });
  }

  @Post("/login")
  async loginPost(@Req() req: Request, @Res() res: Response) {
    if (!checkLoginRateLimit(req.ip ?? "local")) {
      return res.status(429).render("login", { t: textos, user: null, path: "/login", error: "Muitas tentativas. Tente novamente em instantes." });
    }
    const body = req.body as { email?: string; password?: string };
    const user = this.auth.validateUser(body.email ?? "", body.password ?? "");
    if (!user) {
      return res.status(401).render("login", { t: textos, user: null, path: "/login", error: textos.auth.erro });
    }
    const token = this.auth.createSessionToken(user);
    res.cookie("travessia_session", token, { httpOnly: true, sameSite: "lax", secure: false, maxAge: 1000 * 60 * 60 * 2, path: "/" });
    return res.redirect("/");
  }

  @Post("/logout")
  logout(@Res() res: Response) {
    res.clearCookie("travessia_session", { path: "/" });
    return res.redirect("/login");
  }

  @Get("/")
  async home(@Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.render("landing", { ...baseContext(req), ...landingContext() });
    (req as RequestWithUser).user = user;
    const runs = await this.svc.listRuns();
    const latestRaw = runs[0] ?? null;
    let monthly: Array<{ month: string; totalCents: number }> = [];
    let totalRead = 0, totalLoaded = 0, totalRejected = 0, totalAlerted = 0, openAlerts = 0;
    let latest: ReturnType<typeof enrichRun> | null = null;
    if (latestRaw) {
      latest = enrichRun(latestRaw, runs.length);
      monthly = await this.svc.getMonthlyTotals(latestRaw.id);
      for (const tr of latestRaw.tableResults) { totalRead += tr.rowsRead; totalLoaded += tr.rowsLoaded; totalRejected += tr.rowsRejected; totalAlerted += tr.rowsAlerted ?? 0; }
      openAlerts = await this.svc.getAlerts(latestRaw.id, { status: "aberto", page: 1, pageSize: 1 }).then((r) => r.total);
    }
    return res.render("home", { ...baseContext(req as RequestWithUser), runs, latest, monthly, totalRead, totalLoaded, totalRejected, totalAlerted, openAlerts });
  }

  @Get("/migrations/:id")
  async migrationDetail(@Param("id") id: string, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const monthly = await this.svc.getMonthlyTotals(id);
    const totalRead = runRaw.tableResults.reduce((a, t) => a + t.rowsRead, 0);
    const totalLoaded = runRaw.tableResults.reduce((a, t) => a + t.rowsLoaded, 0);
    const totalRejected = runRaw.tableResults.reduce((a, t) => a + t.rowsRejected, 0);
    const totalAlerted = runRaw.tableResults.reduce((a, t) => a + (t.rowsAlerted ?? 0), 0);
    const openAlerts = await this.svc.getAlerts(id, { status: "aberto", page: 1, pageSize: 1 }).then((r) => r.total);
    return res.render("migration", { ...baseContext(req), run, monthly, totalRead, totalLoaded, totalRejected, totalAlerted, openAlerts });
  }

  @Get("/migrations/:id/tables/:table")
  async tableDetail(@Param("id") id: string, @Param("table") table: string, @Query("page") page: string | undefined, @Query("q") q: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const p = parseIntOr(page, 1);
    const data = await this.svc.getTableRows(id, table, p, 20, q);
    const totalPages = Math.max(1, Math.ceil(data.total / 20));
    const columns = data.rows.length > 0 ? Object.keys(data.rows[0] as Record<string, unknown>).filter((k) => !["migrationRunId", "sourceRowHash", "createdAt"].includes(k)) : [];
    return res.render("table", { ...baseContext(req), run, tableName: table, rows: data.rows, columns, total: data.total, page: p, totalPages, q: q ?? "", hasPrev: p > 1, hasNext: p < totalPages, prevPage: p - 1, nextPage: p + 1 });
  }

  @Get("/migrations/:id/rejections")
  async rejectionsPage(@Param("id") id: string, @Query("tableName") tableName: string | undefined, @Query("status") status: string | undefined, @Query("q") q: string | undefined, @Query("page") page: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const p = parseIntOr(page, 1);
    const data = await this.svc.getRejections(id, { tableName: tableName || undefined, status: status || undefined, q: q || undefined, page: p, pageSize: 20 });
    const totalPages = Math.max(1, Math.ceil(data.total / 20));
    return res.render("rejections", { ...baseContext(req), run, rejections: data.rows, total: data.total, page: p, totalPages, tableName: tableName ?? "", status: status ?? "", q: q ?? "", hasPrev: p > 1, hasNext: p < totalPages, prevPage: p - 1, nextPage: p + 1 });
  }

  @Get("/migrations/:id/alerts")
  async alertsPage(@Param("id") id: string, @Query("tableName") tableName: string | undefined, @Query("status") status: string | undefined, @Query("code") code: string | undefined, @Query("q") q: string | undefined, @Query("page") page: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const p = parseIntOr(page, 1);
    const data = await this.svc.getAlerts(id, { tableName: tableName || undefined, status: status || undefined, code: code || undefined, q: q || undefined, page: p, pageSize: 20 });
    const totalPages = Math.max(1, Math.ceil(data.total / 20));
    return res.render("alerts", { ...baseContext(req), run, alerts: data.rows, total: data.total, page: p, totalPages, tableName: tableName ?? "", status: status ?? "", code: code ?? "", q: q ?? "", hasPrev: p > 1, hasNext: p < totalPages, prevPage: p - 1, nextPage: p + 1 });
  }

  @Get("/migrations/:id/audit")
  async auditPage(@Param("id") id: string, @Query("page") page: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const p = parseIntOr(page, 1);
    const data = await this.svc.listAudit(id, p, 50);
    const totalPages = Math.max(1, Math.ceil(data.total / 50));
    return res.render("audit", { ...baseContext(req), run, events: data.rows, total: data.total, page: p, totalPages, hasPrev: p > 1, hasNext: p < totalPages, prevPage: p - 1, nextPage: p + 1 });
  }

  @Get("/migrations/:id/report")
  async reportPage(@Param("id") id: string, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const runRaw = await this.svc.getRun(id);
    if (!runRaw) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const runs = await this.svc.listRuns();
    const index = runs.length - runs.findIndex((r) => r.id === id);
    const run = enrichRun(runRaw, index > 0 ? index : 1);
    const monthly = await this.svc.getMonthlyTotals(id);
    const verify = await this.svc.getVerifyReport(id);
    const rejections = await this.svc.getRejections(id, { page: 1, pageSize: 500 });
    const alerts = await this.svc.getAlerts(id, { page: 1, pageSize: 500 });
    return res.render("report", { ...baseContext(req), run, monthly, verify, rejections: rejections.rows, alerts: alerts.rows, layout: false });
  }

  @Get("*path")
  notFound(@Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (user) req.user = user;
    return res.status(404).render("404", { ...baseContext(req), message: textos.erros.naoEncontradoDetalhe });
  }
}
