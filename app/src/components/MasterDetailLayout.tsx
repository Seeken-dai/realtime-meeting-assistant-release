import type { CSSProperties, ReactNode } from "react";

export interface MasterDetailLayoutProps {
  sidebarHeader: ReactNode;
  sidebarContent: ReactNode;
  sidebarFooter?: ReactNode;
  detailContent: ReactNode;
  sidebarWidth?: number;
  className?: string;
}

export function MasterDetailLayout({
  sidebarHeader,
  sidebarContent,
  sidebarFooter,
  detailContent,
  sidebarWidth = 272,
  className = "",
}: MasterDetailLayoutProps) {
  return (
    <div
      className={`master-detail ${className}`.trim()}
      style={{ "--master-w": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className="master-pane">
        <div className="master-pane-header">{sidebarHeader}</div>
        <div className="master-pane-list">{sidebarContent}</div>
        {sidebarFooter && (
          <div className="master-pane-footer">{sidebarFooter}</div>
        )}
      </aside>
      <section className="detail-pane">{detailContent}</section>
    </div>
  );
}
