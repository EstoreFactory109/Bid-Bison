import { AppstoreOutlined, ExportOutlined } from "@ant-design/icons";
import { Button, Dropdown, Tooltip } from "antd";
import React, { useState } from "react";

// The sister products. Each opens in a new tab: signing in there is its own login.
const OTHER_APPS = [
  { name: "SellerQI", href: "https://members.sellerqi.com/", logo: "/assets/media/sellerqi-icon.png" },
  { name: "Refunzo", href: "https://members.refunzo.com/app/", logo: "/assets/media/refunzo-icon.png" },
];

/**
 * A grid button at the far right of the top bar. It opens a small window headed
 * "Our other apps" with SellerQI and Refunzo (logo and name).
 */
const OtherAppsMenu = () => {
  const [open, setOpen] = useState(false);

  return (
    <Dropdown
      open={open}
      onOpenChange={setOpen}
      trigger={["click"]}
      placement="bottomRight"
      popupRender={() => (
        <div
          role="menu"
          aria-label="Our other apps"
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
            Our other apps
          </div>
          <div style={{ padding: 8, display: "flex", flexDirection: "column", gap: 4 }}>
            {OTHER_APPS.map((app) => (
              <a
                key={app.name}
                href={app.href}
                target="_blank"
                rel="noopener noreferrer"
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
                <ExportOutlined style={{ fontSize: 12, color: "var(--color-text-disabled)" }} />
              </a>
            ))}
          </div>
          <style>{`.other-apps-item:hover { background: var(--color-hover-bg); }`}</style>
        </div>
      )}
    >
      <Tooltip title={open ? "" : "Our other apps"} placement="left">
        <Button
          type="text"
          shape="circle"
          aria-label="Our other apps"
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
