import { Injectable } from "@nestjs/common";
import crypto from "node:crypto";

export type UserRole = "admin" | "leitura";

export interface DemoUser {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  password: string;
}

const DEMO_USERS: DemoUser[] = [
  { id: 1, email: "admin@travessia.local", name: "Administradora", role: "admin", password: "travessia123" },
  { id: 2, email: "leitura@travessia.local", name: "Leitor", role: "leitura", password: "travessia123" },
];

export interface SessionPayload {
  uid: number;
  email: string;
  name: string;
  role: UserRole;
  exp: number;
}

function secret(): string {
  return process.env.SESSION_SECRET ?? "travessia-demo-secret";
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
}

@Injectable()
export class AuthService {
  listDemoUsers(): Array<Pick<DemoUser, "email" | "role" | "name">> {
    return DEMO_USERS.map(({ email, role, name }) => ({ email, role, name }));
  }

  validateUser(email: string, password: string): DemoUser | null {
    const user = DEMO_USERS.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (!user) return null;
    if (user.password !== password) return null;
    return user;
  }

  createSessionToken(user: DemoUser): string {
    const payload: SessionPayload = {
      uid: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      exp: Date.now() + 1000 * 60 * 60 * 2, // 2h
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = sign(body);
    return `${body}.${sig}`;
  }

  readSessionToken(token: string | undefined | null): SessionPayload | null {
    if (!token) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    const expected = sign(body);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
      if (payload.exp < Date.now()) return null;
      return payload;
    } catch {
      return null;
    }
  }
}
