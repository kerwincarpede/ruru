import "./settings.css";
import { useEffect, useRef, type FocusEvent, type ReactNode } from "react";
import type { SettingsPage } from "../browser/address";
import { IconButton } from "../ui/Button";
import Icon from "../ui/Icon";
import { useModal } from "../ui/useModal";
import type { ListedPage } from "./pages";
import { useKeyboardRoom } from "./useKeyboardRoom";

interface FrameProps {
  page: SettingsPage | null;
  title: string | undefined;
  phone: boolean;
  chosen: boolean;
  list: ReactNode;
  foot?: ReactNode;
  above?: ReactNode;
  back: ReactNode;
  saved?: boolean;
  revision?: number;
  onClose: () => void;
  children: ReactNode;
}

const reveal = ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
  if (target !== currentTarget && target.matches(":focus-visible")) target.scrollIntoView?.({ block: "nearest" });
};

export default function Frame({ page, title, phone, chosen, list, foot, above, back, saved = false, revision, onClose, children }: FrameProps) {
  const box = useModal<HTMLDivElement>(onClose);
  const scroll = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const listed = useRef(false);
  const last = useRef<string | null>(null);
  useKeyboardRoom();
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [page]);
  useEffect(() => {
    if (document.activeElement === document.body) scroll.current?.focus({ preventScroll: true });
  }, [revision]);
  useEffect(() => {
    if (!phone) return;
    if (chosen) {
      last.current = page;
      if (listed.current) box.current?.querySelector<HTMLElement>(".settings-back")?.focus({ preventScroll: true });
    } else if (last.current) {
      side.current?.querySelector<HTMLElement>(`[data-page="${last.current}"], [href$="/${last.current}"]`)?.focus({ preventScroll: true });
    }
    listed.current = !chosen;
  }, [phone, chosen, page, box]);
  const shut = <IconButton icon="close" label="Close settings" kind="flat" className="settings-shut" onClick={onClose} />;
  return (
    <div
      className="scrim settings-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={box} className={`settings-box${chosen ? " is-open" : ""}`} role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1}>
        {above}
        <div ref={side} className="settings-list" inert={phone && chosen}>
          <header>
            <h2>Settings</h2>
            {phone && shut}
          </header>
          <nav aria-label="Settings pages">{list}</nav>
          {foot}
        </div>
        <div className="settings-page" inert={phone && !chosen}>
          <header>
            {phone && back}
            <h2>{title}</h2>
            <p className="settings-saved" role="status">
              {saved && (
                <>
                  <Icon name="check" />
                  Saved
                </>
              )}
            </p>
            {!phone && shut}
          </header>
          <div ref={scroll} className="settings-scroll" tabIndex={-1} onFocus={reveal}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ListItem({ item, summary }: { item: ListedPage; summary?: string }) {
  return (
    <>
      <Icon name={item.icon} />
      <span>
        {item.title}
        {summary && <small>{summary}</small>}
      </span>
      <Icon name="chevron-right" />
    </>
  );
}
