import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res, UseGuards, BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { ApiTags, ApiOperation } from "@nestjs/swagger";
import type { Response, Request } from "express";
import { AuthService } from "../auth/auth.service.js";
import { AuthGuard, Roles } from "../auth/auth.guard.js";
import type { RequestWithUser } from "../auth/auth.guard.js";
import { MigrationService } from "../migration/migration.service.js";
import { textos } from "../textos.js";

function parseIntOr(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

// Rate limit simples só para login (memória local)
const loginHits = new Map<string, { count: number; resetAt: number }>();
function checkLoginRateLimit(ip: string): void {
  const limit = Number(process.env.LOGIN_RATE_LIMIT ?? 20);
  const windowMs = Number(process.env.LOGIN_RATE_WINDOW_MS ?? 60_000);
  const now = Date.now();
  const cur = loginHits.get(ip);
  if (!cur || cur.resetAt <= now) {
    loginHits.set(ip, { count: 1, resetAt: now + windowMs });
    return;
  }
  cur.count += 1;
  if (cur.count > limit) {
    const err = new Error("Muitas tentativas de login. Tente novamente em instantes.");
    (err as Error & { status?: number }).status = 429;
    throw err;
  }
}
export function resetLoginRateLimitForTests(): void {
  loginHits.clear();
}

@ApiTags("migrations")
@Controller("api")
export class ApiController {
  constructor(@Inject(MigrationService) private readonly svc: MigrationService, @Inject(AuthService) private readonly auth: AuthService) {}

  @Post("auth/login")
  @ApiOperation({ summary: "Login de demonstração" })
  async login(@Body() body: { email?: string; password?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    checkLoginRateLimit(req.ip ?? "local");
    const user = this.auth.validateUser(body.email ?? "", body.password ?? "");
    if (!user) throw new UnauthorizedException(textos.auth.erro);
    const token = this.auth.createSessionToken(user);
    res.cookie("travessia_session", token, { httpOnly: true, sameSite: "lax", secure: false, maxAge: 1000 * 60 * 60 * 2, path: "/" });
    return { ok: true, user: { email: user.email, name: user.name, role: user.role } };
  }

  @Post("auth/logout")
  @ApiOperation({ summary: "Sair" })
  async logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie("travessia_session", { path: "/" });
    return { ok: true };
  }

  @Get("auth/me")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Usuário atual" })
  async me(@Req() req: RequestWithUser) {
    return { user: req.user };
  }

  @Get("migrations")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Lista migrações" })
  async listMigrations() {
    return { items: await this.svc.listRuns() };
  }

  @Post("migrations")
  @UseGuards(AuthGuard)
  @Roles("admin")
  @ApiOperation({ summary: "Executa migração a partir de um arquivo Access" })
  async createMigration(@Body() body: { sourcePath?: string }, @Req() req: RequestWithUser) {
    const sourcePath = body.sourcePath;
    if (!sourcePath) throw new BadRequestException("sourcePath é obrigatório");
    const result = await this.svc.createMigration(sourcePath, req.user?.email ?? "api");
    return { ok: true, ...result };
  }

  @Get("migrations/:id")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Detalhe de uma migração" })
  async getMigration(@Param("id") id: string) {
    const run = await this.svc.getRun(id);
    if (!run) throw new NotFoundException("Migração não encontrada");
    const monthly = await this.svc.getMonthlyTotals(id);
    return { run, monthly };
  }

  @Get("migrations/:id/tables")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Tabelas da migração" })
  async getTables(@Param("id") id: string) {
    const tables = await this.svc.getTables(id);
    if (!tables) throw new NotFoundException("Migração não encontrada");
    return { items: tables };
  }

  @Get("migrations/:id/tables/:table/rows")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Linhas de uma tabela (paginação/busca)" })
  async getRows(
    @Param("id") id: string,
    @Param("table") table: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
    @Query("q") q?: string,
  ) {
    const p = parseIntOr(page, 1);
    const ps = Math.min(parseIntOr(pageSize, 20), 100);
    return this.svc.getTableRows(id, table, p, ps, q);
  }

  @Get("migrations/:id/rejections")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Rejeições da migração" })
  async getRejections(
    @Param("id") id: string,
    @Query("tableName") tableName?: string,
    @Query("status") status?: string,
    @Query("ruleCode") ruleCode?: string,
    @Query("q") q?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    const p = parseIntOr(page, 1);
    const ps = Math.min(parseIntOr(pageSize, 20), 100);
    return this.svc.getRejections(id, { tableName, status, ruleCode, q, page: p, pageSize: ps });
  }

  @Post("migrations/:id/rejections/:rejectionId/correct")
  @UseGuards(AuthGuard)
  @Roles("admin")
  @ApiOperation({ summary: "Corrige uma rejeição e reprocessa" })
  async correct(
    @Param("id") _id: string,
    @Param("rejectionId") rejectionId: string,
    @Body() body: { fieldName?: string; newValue?: string; reason?: string },
    @Req() req: RequestWithUser,
  ) {
    if (!body.fieldName || body.newValue === undefined || !body.reason) {
      throw new BadRequestException("fieldName, newValue e reason são obrigatórios");
    }
    const result = await this.svc.correctRejection({
      rejectionId: Number(rejectionId),
      fieldName: body.fieldName,
      newValue: String(body.newValue),
      reason: body.reason,
      actor: req.user?.email ?? "api",
    });
    return result;
  }

  @Get("migrations/:id/alerts")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Alertas de qualidade da migração" })
  async getAlerts(
    @Param("id") id: string,
    @Query("tableName") tableName?: string,
    @Query("status") status?: string,
    @Query("code") code?: string,
    @Query("q") q?: string,
    @Query("page") page?: string,
    @Query("pageSize") pageSize?: string,
  ) {
    const p = parseIntOr(page, 1);
    const ps = Math.min(parseIntOr(pageSize, 20), 100);
    return this.svc.getAlerts(id, { tableName, status, code, q, page: p, pageSize: ps });
  }

  @Post("migrations/:id/alerts/:alertId/correct")
  @UseGuards(AuthGuard)
  @Roles("admin")
  @ApiOperation({ summary: "Corrige um alerta e reprocessa" })
  async correctAlert(
    @Param("id") _id: string,
    @Param("alertId") alertId: string,
    @Body() body: { fieldName?: string; newValue?: string; reason?: string },
    @Req() req: RequestWithUser,
  ) {
    if (!body.fieldName || body.newValue === undefined || !body.reason) {
      throw new BadRequestException("fieldName, newValue e reason são obrigatórios");
    }
    const result = await this.svc.correctAlert({
      alertId: Number(alertId),
      fieldName: body.fieldName,
      newValue: String(body.newValue),
      reason: body.reason,
      actor: req.user?.email ?? "api",
    });
    return result;
  }

  @Get("migrations/:id/audit")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Trilha de auditoria (somente leitura)" })
  async getAudit(@Param("id") id: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string) {
    return this.svc.listAudit(id, parseIntOr(page, 1), Math.min(parseIntOr(pageSize, 50), 200));
  }

  @Get("migrations/:id/verify")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Executa verificação da migração" })
  async verify(@Param("id") id: string) {
    const report = await this.svc.getVerifyReport(id);
    if (!report) throw new NotFoundException("Migração não encontrada");
    return report;
  }

  @Get("migrations/:id/export/rejections.csv")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Exporta rejeições em CSV" })
  async exportRejections(@Param("id") id: string, @Res() res: Response) {
    const { rows } = await this.svc.getRejections(id, { page: 1, pageSize: 5000 });
    const header = ["id", "tabela", "linha", "pk_origem", "coluna", "regra", "motivo", "valor_original", "status"];
    const lines = rows.map((r) => [r.id, r.sourceTable, r.rowIndex, r.sourcePk ?? "", r.columnName ?? "", r.ruleCode, r.reason, r.rawValue ?? "", r.status].map(csvEscape).join(","));
    const csv = [header.join(","), ...lines].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="rejeicoes-${id}.csv"`);
    res.send("\uFEFF" + csv);
  }

  @Get("migrations/:id/export/audit.csv")
  @UseGuards(AuthGuard)
  @ApiOperation({ summary: "Exporta auditoria em CSV" })
  async exportAudit(@Param("id") id: string, @Res() res: Response) {
    const { rows } = await this.svc.listAudit(id, 1, 10000);
    const header = ["id", "quando", "ator", "acao", "entidade", "entidade_id", "detalhe"];
    const lines = rows.map((r) => [r.id, r.createdAt.toISOString(), r.actor, r.action, r.entityType, r.entityId ?? "", r.detail ?? ""].map(csvEscape).join(","));
    const csv = [header.join(","), ...lines].join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="auditoria-${id}.csv"`);
    res.send("\uFEFF" + csv);
  }
}

function csvEscape(value: unknown): string {
  const s = String(value ?? "");
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
