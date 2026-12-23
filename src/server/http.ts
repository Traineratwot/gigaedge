import { timingSafeEqual } from "node:crypto";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function readBody(request: Request, optional = false): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new HttpError(400, "Ожидался JSON-объект");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (optional && error instanceof SyntaxError) return {};
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Некорректный JSON");
  }
}

export function stringField(body: Record<string, unknown>, key: string, required = false): string | undefined {
  const value = body[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || (required && !value.trim())) {
    throw new HttpError(400, `Поле ${key} должно быть непустой строкой`);
  }
  return value;
}

export function booleanField(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new HttpError(400, `Поле ${key} должно быть boolean`);
  return value;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authorizedBearer(request: Request, token: string): boolean {
  if (!token) return false;
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") && safeEqual(header.slice(7), token);
}

export function authorized(request: Request, password: string): boolean {
  if (!password) return true;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Basic ")) return false;
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    return separator >= 0 && safeEqual(decoded.slice(0, separator), "admin") && safeEqual(decoded.slice(separator + 1), password);
  } catch {
    return false;
  }
}

export function unauthorized(): Response {
  return Response.json(
    { error: "Требуется авторизация" },
    { status: 401, headers: { "WWW-Authenticate": 'Basic realm="GigaEdge", charset="UTF-8"' } },
  );
}
