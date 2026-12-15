import { AppstoreOutlined, RightOutlined } from "@ant-design/icons";
import { Button, Dropdown, Tooltip } from "antd";
import React, { useState } from "react";
import { esfServicesUrl, isEsfLoginEnabled } from "../../core/auth/esfSession";

// The other eStore Factory tools, named as on eStore Factory's services page. Each goes to that page (same tab),
// where the tool is opened or started.
const otherTools = () => [
  { name: "Amazon FBA Refunds Tool", href: esfServicesUrl(), logo: "/assets/media/refunzo-icon.png" },
];

/**
 * A grid button at the far right of the top bar. It opens a small window headed "Our other tools" with the
 * Amazon FBA Refunds Tool, which goes to eStore Factory's services page. Hidden when eStore Factory is not set up.
 */
const OtherAppsMenu = () => {
  const [open, setOpen] = useState(false);
  if (!isEsfLoginEnabled()) return null;

  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      trigger={["click"]}
      placement="bottomRight"
      popupRender={() => (
        <div
          role="menu"
          aria-label="Our other tools"
          style={{
            width: 264,
            overflow: "hidden",
            borderRadius: 10,
            border: "1px solid var(--color-border)",
            background: "var(--color-surface-raised)",
            boxShadow: "0px 0px 30px rgba(0, 0, 0, 0.3)",
          }}
        >
          <div
            style={{
              padding: "12px 16px",
              borderBottom: "1px solid var(--color-border)",
              background: "var(--color-surface)",
              fontSize: 13,
              fontWeight: 700,
              color: "var(--color-text-primary)",
            }}
          >
            Our other tools
          </div>
          <div style={{ padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
            {otherTools().map((app) => (
              <a
                key={app.name}
                href={app.href}
                role="menuitem"
                onClick={() => setOpen(false)}
                className="other-apps-item"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 10px",
                  borderRadius: 8,
                  color: "var(--color-text-primary)",
                  textDecoration: "none",
                }}
              >
                <span
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flex: "none",
                    width: 40,
                    height: 40,
                    padding: 6,
                    borderRadius: 8,
                    background: "#fff",
                  }}
                >
                  <img src={app.logo} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                </span>
                <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>{app.name}</span>
                <RightOutlined style={{ fontSize: 11, color: "var(--color-text-disabled)" }} />
              </a>
            ))}
          </div>
          <style>{`.other-apps-item:hover { background: var(--color-hover-bg); }`}</style>
        </div>
      )}
    >
      <Tooltip title={open ? "" : "Our other tools"} placement="left">
        <Button
          type="text"
          shape="circle"
          aria-label="Our other tools"
          aria-haspopup="true"
          aria-expanded={open}
          icon={<AppstoreOutlined style={{ fontSize: "16px" }} />}
          style={{
            color: "var(--color-text-muted)",
            width: 36,
            height: 36,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: open ? "var(--color-hover-bg)" : undefined,
          }}
        />
      </Tooltip>
    </Dropdown>
  );
};

export default OtherAppsMenu;
