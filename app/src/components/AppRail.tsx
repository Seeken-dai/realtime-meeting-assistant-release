import {
  History,
  Home,
  Library,
  Mic2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Settings,
  Sun,
} from "lucide-react";
import type { Screen } from "../types";

export type RailMeetingState =
  | "idle"
  | "preparing"
  | "live"
  | "paused"
  | "stopping"
  | "ended";

export interface AppRailProps {
  activeScreen: Screen;
  onNavigate: (screen: Screen) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  meetingStatus?: RailMeetingState;
  /** Optional subtle warning dot on Settings when required credentials are missing. */
  settingsNeedsAttention?: boolean;
}

type PrimaryNavKey = "home" | "meeting" | "history" | "knowledge";

function resolvePrimaryKey(screen: Screen): PrimaryNavKey | "settings" {
  switch (screen) {
    case "home":
      return "home";
    case "prepare":
    case "meeting":
      return "meeting";
    case "history":
    case "history-detail":
      return "history";
    case "projects":
    case "knowledge":
    case "glossary":
      return "knowledge";
    case "settings":
      return "settings";
  }
}

export function AppRail({
  activeScreen,
  onNavigate,
  expanded,
  onToggleExpanded,
  theme,
  onToggleTheme,
  meetingStatus = "idle",
  settingsNeedsAttention = false,
}: AppRailProps) {
  const activeKey = resolvePrimaryKey(activeScreen);
  const isMeetingRunning =
    meetingStatus === "live" ||
    meetingStatus === "preparing" ||
    meetingStatus === "paused" ||
    meetingStatus === "stopping";

  const mainItems: Array<{
    key: PrimaryNavKey;
    label: string;
    target: Screen;
    icon: typeof Home;
    badge?: string;
    pulsing?: "live" | "paused" | null;
  }> = [
    { key: "home", label: "工作台", target: "home", icon: Home },
    {
      key: "meeting",
      label: "会议",
      target: isMeetingRunning ? "meeting" : "prepare",
      icon: isMeetingRunning ? Radio : Mic2,
      badge:
        meetingStatus === "paused"
          ? "暂停"
          : isMeetingRunning
            ? "进行中"
            : undefined,
      pulsing:
        meetingStatus === "paused"
          ? "paused"
          : isMeetingRunning
            ? "live"
            : null,
    },
    { key: "history", label: "会议历史", target: "history", icon: History },
    { key: "knowledge", label: "知识与项目", target: "knowledge", icon: Library },
  ];

  return (
    <nav
      className={`rail ${expanded ? "expanded" : ""}`}
      aria-label="主导航"
    >
      <div className="rail-nav">
        {mainItems.map((item) => {
          const Icon = item.icon;
          const active = activeKey === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={`rail-button ${active ? "active" : ""}`}
              aria-current={active ? "page" : undefined}
              title={expanded ? undefined : item.label}
              onClick={() => onNavigate(item.target)}
            >
              <span className="rail-icon-wrap" aria-hidden="true">
                <Icon size={18} />
                {item.pulsing && (
                  <span
                    className={`rail-live-badge ${
                      item.pulsing === "paused" ? "paused" : ""
                    }`}
                  />
                )}
              </span>
              <span className="rail-label">{item.label}</span>
              {item.badge && (
                <span className="rail-badge-pill">{item.badge}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="rail-bottom">
        <button
          type="button"
          className={`rail-button ${activeKey === "settings" ? "active" : ""}`}
          aria-current={activeKey === "settings" ? "page" : undefined}
          title={expanded ? undefined : "设置"}
          onClick={() => onNavigate("settings")}
        >
          <span className="rail-icon-wrap" aria-hidden="true">
            <Settings size={18} />
            {settingsNeedsAttention && <span className="rail-dot-warn" />}
          </span>
          <span className="rail-label">设置</span>
        </button>

        <button
          type="button"
          className="rail-button"
          title={theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
          onClick={onToggleTheme}
        >
          <span className="rail-icon-wrap" aria-hidden="true">
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </span>
          <span className="rail-label">
            {theme === "dark" ? "浅色外观" : "深色外观"}
          </span>
        </button>

        <button
          type="button"
          className="rail-button"
          title={expanded ? "收起侧栏" : "展开侧栏"}
          aria-expanded={expanded}
          onClick={onToggleExpanded}
        >
          <span className="rail-icon-wrap" aria-hidden="true">
            {expanded ? (
              <PanelLeftClose size={18} />
            ) : (
              <PanelLeftOpen size={18} />
            )}
          </span>
          <span className="rail-label">收起侧栏</span>
        </button>
      </div>
    </nav>
  );
}
