import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Request, Response } from "express";
import { textos } from "./textos.js";

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const message = exception instanceof HttpException ? exception.message : "Erro interno";
    if (status >= 500) {
      console.error("[http]", status, req.method, req.path, exception);
    }

    // For API routes, return JSON
    if (req.path.startsWith("/api/")) {
      return res.status(status).json({
        statusCode: status,
        message,
        error: HttpStatus[status] ?? "Error",
      });
    }

    const context = { t: textos, user: (req as Request & { user?: unknown }).user ?? null, path: req.path, message };
    if (status === 403) return res.status(403).render("403", context);
    if (status === 404) return res.status(404).render("404", context);
    return res.status(status >= 400 && status < 600 ? status : 500).render("500", context);
  }
}
