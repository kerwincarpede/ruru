import type { MailInput, MailSecurity, ReportInput, ReportSettings } from "../app/api";
import { aiInput, type AiChoice } from "./aiDraft";

export interface MailDraft {
  host: string;
  port: string;
  security: MailSecurity;
  username: string;
  password: string;
  from: string;
  to: string;
}

export interface ReportDraft {
  ai: AiChoice | null;
  instructions: string;
  gotify: boolean;
  homeAssistant: boolean;
  email: boolean;
  mail: MailDraft;
  keepDays: string;
  review: boolean;
  reviewer: string;
}

export const MAIL_PORTS: Record<MailSecurity, string> = { tls: "465", starttls: "587", none: "25" };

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
    review: saved.reviewer !== "",
    reviewer: saved.reviewer,
  };
}

export function wholeNumber(text: string, least: number, most: number): number | null {
  const value = Number(text);
  return text.trim() !== "" && Number.isInteger(value) && value >= least && value <= most ? value : null;
}

export function mailPasswordKept(mail: MailDraft, saved: ReportSettings): boolean {
  return (
    saved.mailPasswordSaved &&
    mail.host.trim() === saved.mailHost &&
    Number(mail.port) === saved.mailPort &&
    mail.security === saved.mailSecurity &&
    mail.username.trim() === saved.mailUsername
  );
}

export function mailInput({ port, password, ...rest }: MailDraft): MailInput {
  return { ...rest, port: wholeNumber(port, 1, 65535) ?? 0, password: password || null };
}

export function reviewerModel({ review, reviewer }: Pick<ReportDraft, "review" | "reviewer">): string {
  return review ? reviewer.trim() : "";
}

export function reportInput({ ai, mail, keepDays, review, reviewer, ...rest }: ReportDraft): ReportInput {
  return { ...rest, ai: ai && aiInput(ai), mail: mailInput(mail), keepDays: wholeNumber(keepDays, 1, 365) ?? 0, reviewer: reviewerModel({ review, reviewer }) };
}
