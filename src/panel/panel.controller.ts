import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { AuthService } from "../auth/auth.service.js";
import type { RequestWithUser } from "../auth/auth.guard.js";
import { MigrationService } from "../migration/migration.service.js";
import { textos } from "../textos.js";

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
  return { t: textos, user: req.user ?? null, path: req.path };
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
    if (!user) return res.redirect("/login");
    (req as RequestWithUser).user = user;
    const runs = await this.svc.listRuns();
    const latest = runs[0] ?? null;
    let monthly: Array<{ month: string; totalCents: number }> = [];
    let totalRead = 0, totalLoaded = 0, totalRejected = 0;
    if (latest) {
      monthly = await this.svc.getMonthlyTotals(latest.id);
      for (const tr of latest.tableResults) { totalRead += tr.rowsRead; totalLoaded += tr.rowsLoaded; totalRejected += tr.rowsRejected; }
    }
    return res.render("home", { ...baseContext(req as RequestWithUser), runs, latest, monthly, totalRead, totalLoaded, totalRejected });
  }

  @Get("/migrations/:id")
  async migrationDetail(@Param("id") id: string, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const run = await this.svc.getRun(id);
    if (!run) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const monthly = await this.svc.getMonthlyTotals(id);
    const totalRead = run.tableResults.reduce((a, t) => a + t.rowsRead, 0);
    const totalLoaded = run.tableResults.reduce((a, t) => a + t.rowsLoaded, 0);
    const totalRejected = run.tableResults.reduce((a, t) => a + t.rowsRejected, 0);
    return res.render("migration", { ...baseContext(req), run, monthly, totalRead, totalLoaded, totalRejected });
  }

  @Get("/migrations/:id/tables/:table")
  async tableDetail(@Param("id") id: string, @Param("table") table: string, @Query("page") page: string | undefined, @Query("q") q: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const run = await this.svc.getRun(id);
    if (!run) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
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
    const run = await this.svc.getRun(id);
    if (!run) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const p = parseIntOr(page, 1);
    const data = await this.svc.getRejections(id, { tableName: tableName || undefined, status: status || undefined, q: q || undefined, page: p, pageSize: 20 });
    const totalPages = Math.max(1, Math.ceil(data.total / 20));
    return res.render("rejections", { ...baseContext(req), run, rejections: data.rows, total: data.total, page: p, totalPages, tableName: tableName ?? "", status: status ?? "", q: q ?? "", hasPrev: p > 1, hasNext: p < totalPages, prevPage: p - 1, nextPage: p + 1 });
  }

  @Get("/migrations/:id/audit")
  async auditPage(@Param("id") id: string, @Query("page") page: string | undefined, @Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (!user) return res.redirect("/login");
    req.user = user;
    const run = await this.svc.getRun(id);
    if (!run) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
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
    const run = await this.svc.getRun(id);
    if (!run) return res.status(404).render("404", { ...baseContext(req), message: "Migração não encontrada." });
    const monthly = await this.svc.getMonthlyTotals(id);
    const verify = await this.svc.getVerifyReport(id);
    const rejections = await this.svc.getRejections(id, { page: 1, pageSize: 500 });
    return res.render("report", { ...baseContext(req), run, monthly, verify, rejections: rejections.rows, layout: false });
  }

  @Get("*path")
  notFound(@Req() req: RequestWithUser, @Res() res: Response) {
    const user = this.auth.readSessionToken(req.cookies?.travessia_session);
    if (user) req.user = user;
    return res.status(404).render("404", { ...baseContext(req), message: textos.erros.naoEncontradoDetalhe });
  }
}
