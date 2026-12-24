import type { AppInfo, Settings } from "../app/api";
import type { SettingsPage } from "../browser/address";
import type { IconName } from "../ui/Icon";

export interface ListedPage {
  page: SettingsPage;
  title: string;
  icon: IconName;
}

const PAGES: ListedPage[] = [
  { page: "security-agent", title: "Security agent", icon: "shield" },
  { page: "people", title: "People", icon: "users" },
  { page: "home-assistant", title: "Home Assistant", icon: "plug" },
  { page: "frigate", title: "Frigate", icon: "camera" },
  { page: "appearance", title: "Appearance", icon: "moon" },
  { page: "remote-access", title: "Remote access", icon: "globe" },
  { page: "host-controls", title: "Host controls", icon: "monitor" },
  { page: "updates", title: "Updates", icon: "download" },
];

const UBUNTU_ONLY: SettingsPage[] = ["security-agent", "host-controls"];

type Supports = Pick<AppInfo, "securityAgent"> | null;

export const pagesFor = (info: Supports): ListedPage[] => PAGES.filter(({ page }) => info?.securityAgent || !UBUNTU_ONLY.includes(page));

export const firstPage = (info: Supports, { frigateUrl }: Pick<Settings, "frigateUrl">): SettingsPage => (info?.securityAgent && frigateUrl ? "security-agent" : "frigate");

export const titleOf = (page: SettingsPage | null): string | undefined => PAGES.find((item) => item.page === page)?.title;
