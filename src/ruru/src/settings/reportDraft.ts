import type { MailInput, MailSecurity, ReportInput, ReportSettings } from "../app/api";
import { aiInput, type AiChoice } from "./aiDraft";

/** The mail server as it is on the page. */
export interface MailDraft {
  host: string;
  port: string;
  security: MailSecurity;
  username: string;
  password: string;
  from: string;
  to: string;
}

/** The report settings as they are on the page. */
export interface ReportDraft {
  /** Null for the AI that assesses incidents live. */
  ai: AiChoice | null;
  instructions: string;
  gotify: boolean;
  homeAssistant: boolean;
  email: boolean;
  mail: MailDraft;
  keepDays: string;
}

/** The port mail servers usually take reports on, for each kind of connection. */
export const MAIL_PORTS: Record<MailSecurity, string> = { tls: "465", starttls: "587", none: "25" };

/** The page as it opens, without the saved key and password. */
export function savedReportDraft(saved: ReportSettings): ReportDraft {
  return {
    ai: saved.ownAi ? { provider: saved.aiProvider, model: saved.aiModel, url: saved.aiUrl, key: "" } : null,
    instructions: saved.instructions,
    gotify: saved.gotify,
    homeAssistant: saved.homeAssistant,
    email: saved.email,
    mail: {
      host: saved.mailHost,
      port: saved.mailPort ? String(saved.mailPort) : MAIL_PORTS[saved.mailSecurity],
      security: saved.mailSecurity,
      username: saved.mailUsername,
      password: "",
      from: saved.mailFrom,
      to: saved.mailTo,
    },
    keepDays: String(saved.keepDays),
  };
}

/** A whole number from `least` to `most`, or null. */
export function wholeNumber(text: string, least: number, most: number): number | null {
  const value = Number(text);
  return text.trim() !== "" && Number.isInteger(value) && value >= least && value <= most ? value : null;
}

/** Whether the saved password still belongs to the server and account on the page. */
export function mailPasswordKept(mail: MailDraft, saved: ReportSettings): boolean {
  return (
    saved.mailPasswordSaved &&
    mail.host.trim() === saved.mailHost &&
    Number(mail.port) === saved.mailPort &&
    mail.security === saved.mailSecurity &&
    mail.username.trim() === saved.mailUsername
  );
}

/** The mail server for Rust, which explains a port of 0. An empty password keeps the saved one. */
export function mailInput({ port, password, ...rest }: MailDraft): MailInput {
  return { ...rest, port: wholeNumber(port, 1, 65535) ?? 0, password: password || null };
}

/** The report settings for Rust, which explains 0 days. */
export function reportInput({ ai, mail, keepDays, ...rest }: ReportDraft): ReportInput {
  return { ...rest, ai: ai && aiInput(ai), mail: mailInput(mail), keepDays: wholeNumber(keepDays, 1, 365) ?? 0 };
}
