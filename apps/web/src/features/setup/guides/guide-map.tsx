import type { ComponentType } from "react";
import { AppGuide, AppRemoveGuide } from "./app-guides";
import { AdminUserGuide, DockerAccessGuide, Fail2banGuide, FirewallGuide, SshHardeningGuide, SshPortGuide } from "./access-guides";
import { DatabaseContainerGuide, DatabaseContainerRemoveGuide } from "./container-guides";
import { MariadbDatabaseGuide, MariadbGuide, PostgresDatabaseGuide, PostgresqlGuide, RedisGuide } from "./database-guides";
import { BuildToolsGuide, DockerGuide, DockerSwitchGuide, EssentialsGuide, GoGuide, NodeGuide, Pm2Guide, PythonGuide, WebServerGuide } from "./software-guides";
import { SiteGuide, SiteRemoveGuide, SiteRenewGuide } from "./site-guides";
import { PanelDomainGuide } from "./panel-guides";
import {
  GitConfigGuide,
  HtopConfigGuide,
  NeovimReleaseGuide,
  NvimConfigGuide,
  TmuxConfigGuide,
  ToolGuide,
  ToolRemoveGuide,
  VimConfigGuide,
} from "./tool-guides";
import { HostnameGuide, SwapGuide, SystemUpgradeGuide, TimezoneGuide, UnattendedUpgradesGuide } from "./system-guides";
import {
  DefaultEditorGuide,
  DotfilesGuide,
  LoginMessageGuide,
  TerminalProfileGuide,
  UserRenameGuide,
  UserShellGuide,
  ZshSetupGuide,
} from "./terminal-guides";
import type { GuideContext } from "./guide-context";

/** Recipe id → its "Need help?" guide. Every recipe in the catalog has one. */
export const GUIDES: Record<string, ComponentType<GuideContext>> = {
  "admin-user": AdminUserGuide,
  app: AppGuide,
  "app-remove": AppRemoveGuide,
  "build-tools": BuildToolsGuide,
  "database-container": DatabaseContainerGuide,
  "database-container-remove": DatabaseContainerRemoveGuide,
  docker: DockerGuide,
  "docker-switch": DockerSwitchGuide,
  "docker-access": DockerAccessGuide,
  essentials: EssentialsGuide,
  fail2ban: Fail2banGuide,
  "git-config": GitConfigGuide,
  firewall: FirewallGuide,
  go: GoGuide,
  hostname: HostnameGuide,
  "mariadb-database": MariadbDatabaseGuide,
  mariadb: MariadbGuide,
  "neovim-release": NeovimReleaseGuide,
  node: NodeGuide,
  "nvim-config": NvimConfigGuide,
  pm2: Pm2Guide,
  "postgres-database": PostgresDatabaseGuide,
  postgresql: PostgresqlGuide,
  python: PythonGuide,
  redis: RedisGuide,
  site: SiteGuide,
  "site-remove": SiteRemoveGuide,
  "site-renew": SiteRenewGuide,
  "ssh-hardening": SshHardeningGuide,
  "ssh-port": SshPortGuide,
  swap: SwapGuide,
  "system-upgrade": SystemUpgradeGuide,
  timezone: TimezoneGuide,
  "tmux-config": TmuxConfigGuide,
  tool: ToolGuide,
  "tool-remove": ToolRemoveGuide,
  "unattended-upgrades": UnattendedUpgradesGuide,
  "vim-config": VimConfigGuide,
  "web-server": WebServerGuide,
  "user-shell": UserShellGuide,
  "default-editor": DefaultEditorGuide,
  "user-rename": UserRenameGuide,
  "zsh-setup": ZshSetupGuide,
  "terminal-profile": TerminalProfileGuide,
  "login-message": LoginMessageGuide,
  dotfiles: DotfilesGuide,
  "htop-config": HtopConfigGuide,
  "panel-domain": PanelDomainGuide,
};

/** The recipe ids that have a guide, for the catalog test. */
export const GUIDED_RECIPES: readonly string[] = Object.keys(GUIDES);
