import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { ValidationPipe } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import cookieParser from "cookie-parser";
import path from "node:path";
import hbs from "hbs";
import type { NextFunction, Request, Response } from "express";
import { AppModule } from "./app.module.js";
import { ensureDatabaseUrl } from "./migration/env.js";
import { HttpExceptionFilter } from "./http-exception.filter.js";
import { getPrisma } from "./migration/db.js";

async function bootstrap(): Promise<void> {
  ensureDatabaseUrl();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Atrás de proxy reverso (TRUST_PROXY=1), req.ip vem do X-Forwarded-For, pulando os
  // saltos de rede privada; sem isso o limite de login seria um só para todos os visitantes.
  if (process.env.TRUST_PROXY === "1") {
    app.set("trust proxy", "loopback, linklocal, uniquelocal");
  }

  // Health check com consulta ao banco, antes das rotas do Nest (o painel tem rota curinga).
  app.use("/health", (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    getPrisma()
      .$queryRawUnsafe("SELECT 1")
      .then(() => res.json({ status: "ok", db: "ok" }))
      .catch(() => res.status(503).json({ status: "error", db: "unavailable" }));
  });

  app.use(cookieParser(process.env.SESSION_SECRET ?? "travessia-demo-secret"));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false }));
  app.useGlobalFilters(new HttpExceptionFilter());

  // Cabeçalhos de segurança
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    next();
  });

  const root = process.cwd();
  app.useStaticAssets(path.join(root, "public"));
  app.setBaseViewsDir(path.join(root, "views"));
  app.setViewEngine("hbs");
  hbs.registerPartials(path.join(root, "views", "partials"));

  hbs.registerHelper("eq", (...args: unknown[]) => args[0] === args[1]);
  hbs.registerHelper("json", (...args: unknown[]) => JSON.stringify(args[0]));
  hbs.registerHelper("centsBRL", (...args: unknown[]) => {
    const cents = args[0];
    if (cents === null || cents === undefined) return "-";
    const n = Number(cents);
    const neg = n < 0;
    const abs = Math.abs(n);
    const intPart = Math.floor(abs / 100);
    const frac = String(abs % 100).padStart(2, "0");
    const intFormatted = String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `${neg ? "-" : ""}R$ ${intFormatted},${frac}`;
  });
  hbs.registerHelper("dateBR", (...args: unknown[]) => {
    const value = args[0];
    if (!value) return "-";
    const d = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  });
  hbs.registerHelper("shortHash", (...args: unknown[]) => {
    const h = args[0];
    if (!h || typeof h !== "string") return "-";
    return h.slice(0, 12);
  });
  hbs.registerHelper("inc", (...args: unknown[]) => Number(args[0]) + 1);
  hbs.registerHelper("or", (...args: unknown[]) => {
    const values = args.slice(0, -1);
    return values.some(Boolean);
  });
  hbs.registerHelper("gt", (...args: unknown[]) => Number(args[0]) > Number(args[1]));
  hbs.registerHelper("add1", (...args: unknown[]) => Number(args[0]) + 1);
  hbs.registerHelper("statusLabel", (...args: unknown[]) => {
    const st = String(args[0] ?? "");
    const map: Record<string,string> = { completed: "Concluída", running: "Em andamento", failed: "Falhou", ok: "CONFERIDO", partial: "PENDENTE", error: "DIVERGENTE", pendente: "PENDENTE", corrigida: "CORRIGIDA", aberto: "ABERTO", resolvido: "RESOLVIDO" };
    return map[st] ?? st;
  });

  const config = new DocumentBuilder()
    .setTitle("Travessia")
    .setDescription("Migração de bancos Access para sistema web com validação, rejeições e trilha de auditoria")
    .setVersion("0.1.0")
    .addCookieAuth("travessia_session")
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup("api/docs", app, document);

  const port = Number(process.env.PORT ?? 3070);
  await app.listen(port, "0.0.0.0");
  console.log(`Travessia ouvindo em http://127.0.0.1:${port}`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
