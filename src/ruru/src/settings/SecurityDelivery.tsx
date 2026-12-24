import { testSecurityMail, type MailSecurity, type SecurityAgent } from "../app/api";
import { MAIL_PORTS, mailInput, mailPasswordKept, type MailDraft, type ReportDraft } from "./reportDraft";
import { CheckRow, FieldRow, SelectRow, SwitchRow } from "./rows";
import type { Problem } from "./securityDraft";
import { computer, message, type Test } from "./securityText";

interface SecurityDeliveryProps {
  saved: SecurityAgent;
  linkAddress: string;
  onLinkAddress: (linkAddress: string) => void;
  report: ReportDraft;
  onReport: (part: Partial<ReportDraft>) => void;
  mailTest: Test;
  onMailTest: (test: Test) => void;
  problem: Problem | null;
  remote?: boolean;
}

export default function SecurityDelivery({ saved, linkAddress, onLinkAddress, report, onReport, mailTest, onMailTest, problem, remote = false }: SecurityDeliveryProps) {
  return (
    <>
      <p className="settings-fold-about">Alerts go to Home Assistant, and to everyone with a Gotify server in Settings → People.</p>
      <FieldRow
        id="security-link-address"
        label="Link address"
        hint={`For pictures in Gotify: where phones reach ${computer(remote)}, with a free port. Ruru serves them there unencrypted, at links nobody can guess, for 7 days. Leave it empty for no pictures.`}
        size="wide"
        inputMode="url"
        value={linkAddress}
        placeholder="http://192.168.1.10:8790"
        wrong={problem?.field === "security-link-address" ? problem.message : null}
        onChange={onLinkAddress}
      />
      <div role="group" aria-labelledby="reports-to">
        <h5 id="reports-to" className="settings-sub">
          Send reports to
        </h5>
        <SwitchRow id="reports-gotify" label="Gotify" checked={report.gotify} onChange={(gotify) => onReport({ gotify })} />
        <SwitchRow id="reports-home" label="Home Assistant" checked={report.homeAssistant} onChange={(homeAssistant) => onReport({ homeAssistant })} />
        <SwitchRow id="reports-email" label="Email" checked={report.email} onChange={(email) => onReport({ email })} />
      </div>
      {report.email && (
        <MailFields
          mail={report.mail}
          passwordSaved={saved.report.mailPasswordSaved}
          passwordKept={mailPasswordKept(report.mail, saved.report)}
          onChange={(mail) => onReport({ mail })}
          test={mailTest}
          onTest={onMailTest}
          problem={problem}
        />
      )}
    </>
  );
}

const ENCRYPTION: { value: MailSecurity; label: string }[] = [
  { value: "tls", label: "TLS" },
  { value: "starttls", label: "STARTTLS" },
  { value: "none", label: "None" },
];

interface MailFieldsProps {
  mail: MailDraft;
  passwordSaved: boolean;
  passwordKept: boolean;
  onChange: (mail: MailDraft) => void;
  test: Test;
  onTest: (test: Test) => void;
  problem: Problem | null;
}

function MailFields({ mail, passwordSaved, passwordKept, onChange, test, onTest: setTest, problem }: MailFieldsProps) {
  const change = (part: Partial<MailDraft>) => {
    onChange({ ...mail, ...part });
    setTest({ kind: "idle" });
  };
  const secure = (security: MailSecurity) => change({ security, port: mail.port === MAIL_PORTS[mail.security] ? MAIL_PORTS[security] : mail.port });
  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      await testSecurityMail(mailInput(mail));
      setTest({ kind: "ok" });
    } catch (error) {
      setTest({ kind: "failed", message: message(error) });
    }
  };
  const field = (name: Exclude<keyof MailDraft, "security">) => ({
    id: `mail-${name}`,
    value: mail[name],
    wrong: problem?.field === `mail-${name}` ? problem.message : null,
    onChange: (value: string) => change({ [name]: value }),
  });
  const again = passwordSaved && !passwordKept && mail.username.trim() !== "" && "Enter the password again: Ruru never sends the saved one to another server or account. ";

  return (
    <div role="group" aria-label="Mail server">
      <FieldRow {...field("host")} label="Mail server" inputMode="url" placeholder="smtp.example.com" />
      <SelectRow
        id="mail-security"
        label="Encryption"
        value={mail.security}
        options={ENCRYPTION}
        wrong={problem?.field === "mail-security" ? problem.message : null}
        onChange={secure}
      />
      <FieldRow {...field("port")} label="Port" size="short" inputMode="numeric" />
      <FieldRow {...field("username")} label="Mail username" hint="Leave it empty if the server needs none." />
      <FieldRow {...field("password")} label="Mail password" type="password" placeholder={passwordKept ? "Saved" : ""} hint={<>{again}Kept in a file only your desktop account can read.</>} />
      <FieldRow {...field("from")} label="From" inputMode="email" placeholder="ruru@example.com" />
      <FieldRow {...field("to")} label="To" hint="Put commas between addresses." placeholder="you@example.com" />
      <CheckRow
        label="Connection"
        name="Test the mail server"
        button="Test"
        hint="Sends a test email."
        busy={test.kind === "testing" && "Testing…"}
        disabled={!mail.host.trim() || !mail.from.trim() || !mail.to.trim()}
        well={test.kind === "ok" && "Sent. Check your inbox."}
        failed={test.kind === "failed" ? test.message : null}
        onRun={() => void runTest()}
      />
    </div>
  );
}
