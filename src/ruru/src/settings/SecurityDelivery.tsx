import { testSecurityMail, type MailSecurity, type SecurityAgent } from "../app/api";
import { MAIL_PORTS, mailInput, mailPasswordKept, type MailDraft, type ReportDraft } from "./reportDraft";
import { computer, message, type Test } from "./securityText";

interface SecurityDeliveryProps {
  saved: SecurityAgent;
  linkAddress: string;
  onLinkAddress: (linkAddress: string) => void;
  report: ReportDraft;
  onReport: (part: Partial<ReportDraft>) => void;
  mailTest: Test;
  onMailTest: (test: Test) => void;
  remote?: boolean;
}

export default function SecurityDelivery({ saved, linkAddress, onLinkAddress, report, onReport, mailTest, onMailTest, remote = false }: SecurityDeliveryProps) {
  const settings = saved.report;
  return (
    <>
      <p className="field-hint">Alerts go to Home Assistant, and to everyone with a Gotify server in Settings → People.</p>
      <div className="field">
        <label className="field-label" htmlFor="security-link-address">
          Link address
        </label>
        <input
          id="security-link-address"
          type="text"
          inputMode="url"
          aria-describedby="security-link-address-hint"
          value={linkAddress}
          placeholder="http://192.168.1.10:8790"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onLinkAddress(event.target.value)}
        />
        <span id="security-link-address-hint" className="field-hint">
          For pictures in Gotify: where phones reach {computer(remote)}, with a free port. Ruru serves them there unencrypted, at links nobody can guess, for 7 days. Leave it empty
          for no pictures.
        </span>
      </div>
      <fieldset className="dynamic-priority">
        <legend className="field-label">Send reports to</legend>
        <div className="choices">
          <label className="field-check">
            <input type="checkbox" checked={report.gotify} onChange={(event) => onReport({ gotify: event.target.checked })} />
            <span>Gotify</span>
          </label>
          <label className="field-check">
            <input type="checkbox" checked={report.homeAssistant} onChange={(event) => onReport({ homeAssistant: event.target.checked })} />
            <span>Home Assistant</span>
          </label>
          <label className="field-check">
            <input type="checkbox" checked={report.email} onChange={(event) => onReport({ email: event.target.checked })} />
            <span>Email</span>
          </label>
        </div>
      </fieldset>
      {report.email && (
        <MailFields
          mail={report.mail}
          passwordSaved={settings.mailPasswordSaved}
          passwordKept={mailPasswordKept(report.mail, settings)}
          onChange={(mail) => onReport({ mail })}
          test={mailTest}
          onTest={onMailTest}
        />
      )}
    </>
  );
}

const ENCRYPTION: { value: MailSecurity; name: string }[] = [
  { value: "tls", name: "TLS" },
  { value: "starttls", name: "STARTTLS" },
  { value: "none", name: "None" },
];

function MailFields({ mail, passwordSaved, passwordKept, onChange, test, onTest: setTest }: { mail: MailDraft; passwordSaved: boolean; passwordKept: boolean; onChange: (mail: MailDraft) => void; test: Test; onTest: (test: Test) => void }) {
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
  const field = (id: string, label: string, name: "host" | "port" | "username" | "password" | "from" | "to", placeholder: string, className = "field-grow") => (
    <div className={`field ${className}`}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type={name === "password" ? "password" : "text"}
        inputMode={name === "port" ? "numeric" : undefined}
        value={mail[name]}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => change({ [name]: event.target.value })}
      />
    </div>
  );

  return (
    <div className="settings-part" role="group" aria-label="Mail server">
      <div className="field-row">
        {field("mail-host", "Mail server", "host", "smtp.example.com")}
        {field("mail-port", "Port", "port", "", "field-port")}
        <div className="field">
          <label className="field-label" htmlFor="mail-security">
            Encryption
          </label>
          <select id="mail-security" value={mail.security} onChange={(event) => secure(event.target.value as MailSecurity)}>
            {ENCRYPTION.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field-row">
        {field("mail-username", "Mail username", "username", "")}
        {field("mail-password", "Mail password", "password", passwordKept ? "Saved" : "")}
      </div>
      <div className="field-row">
        {field("mail-from", "From", "from", "ruru@example.com")}
        {field("mail-to", "To", "to", "you@example.com")}
      </div>
      {passwordSaved && !passwordKept && mail.username.trim() !== "" && <p className="field-hint">Enter the password again: Ruru never sends the saved one to another server or account.</p>}
      <span className="field-hint">
        Put commas between addresses. Leave the username empty if the server needs none. Ruru keeps the password in a file only your desktop account can read.
      </span>
      <div className="settings-test" aria-live="polite">
        <button
          type="button"
          aria-label="Test the mail server"
          onClick={() => void runTest()}
          disabled={!mail.host.trim() || !mail.from.trim() || !mail.to.trim() || test.kind === "testing"}
        >
          {test.kind === "testing" ? "Testing…" : "Test"}
        </button>
        {test.kind === "ok" && <p className="test-ok">Sent. Check your inbox.</p>}
        {test.kind === "failed" && (
          <p className="test-failed" role="alert">
            {test.message}
          </p>
        )}
      </div>
    </div>
  );
}
