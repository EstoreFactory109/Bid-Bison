import { Alert, Button, Input, Popconfirm, message } from "antd";
import { useCallback, useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { withAgencyToken } from "../../../../core/auth/tokenStorage";

interface Branding {
  name: string;
  primary: string;
  accent: string;
  logo: string | null;
  version: number;
}

const DEFAULTS = { name: "", primary: "#0F1923", accent: "#F59E0B" };
const MAX_LOGO_BYTES = 250 * 1024;

const failure = (res: unknown, fallback: string): string => {
  const r = res as { status?: boolean; message?: string };
  return (r && r.status === false && r.message) || fallback;
};

/**
 * White-label reports (Aakaar list #94), agency accounts only: the name, two colours and logo that
 * replace Bid Bison on the PPC audit PDF and slide deck and on the scheduled report email for this
 * agency and its clients.
 */
const AgencyBrandingCard = () => {
  const [saved, setSaved] = useState<Branding | null>(null);
  const [name, setName] = useState(DEFAULTS.name);
  const [primary, setPrimary] = useState(DEFAULTS.primary);
  const [accent, setAccent] = useState(DEFAULTS.accent);
  const [logo, setLogo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (b: Branding | null) => {
    setSaved(b);
    setName(b?.name ?? DEFAULTS.name);
    setPrimary(b?.primary ?? DEFAULTS.primary);
    setAccent(b?.accent ?? DEFAULTS.accent);
    setLogo(b?.logo ?? null);
  };

  const load = useCallback(async () => {
    const res = await withAgencyToken(() => httpClient.get<{ data: Branding | null }>("agency/branding"));
    if (res.status) { apply(res.data?.data ?? null); setError(null); }
    else setError(failure(res, "The report branding could not be loaded."));
  }, []);

  useEffect(() => { void load(); }, [load]);

  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) { message.error("The logo must be a PNG or JPEG image."); return; }
    if (file.size > MAX_LOGO_BYTES) { message.error("The logo must be under 250 KB."); return; }
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result));
    reader.readAsDataURL(file);
  };

  const save = async () => {
    setSaving(true);
    const res = await withAgencyToken(() => httpClient.put<{ data: Branding }>("agency/branding", { name, primary, accent, logo: logo ?? "" }));
    setSaving(false);
    if (!res.status) { message.error(failure(res, "The branding could not be saved.")); return; }
    apply(res.data?.data ?? null);
    message.success("Saved. New reports use this look.");
  };

  const remove = async () => {
    const res = await withAgencyToken(() => httpClient.delete("agency/branding"));
    if (!res.status) { message.error(failure(res, "The branding could not be removed.")); return; }
    apply(null);
    message.success("Removed. Reports use the Bid Bison look again.");
  };

  return (
    <div style={{ background: "#fff", borderRadius: 12, padding: 24, marginTop: 24, border: "1px solid #E2E8F0" }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>Report branding</h3>
      <p style={{ color: "#64748B", fontSize: 13, margin: "4px 0 16px" }}>
        Your name, colours and logo on the PPC audit PDF, the slide deck and the scheduled report emails, for you and your clients.
      </p>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <div style={{ display: "grid", gap: 12, maxWidth: 420 }}>
        <label>
          <div style={{ fontSize: 12, color: "#64748B", marginBottom: 4 }}>Name on the reports</div>
          <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Your agency name" />
        </label>
        <div style={{ display: "flex", gap: 16 }}>
          <label>
            <div style={{ fontSize: 12, color: "#64748B", marginBottom: 4 }}>Main colour (headings, title slide)</div>
            <input type="color" value={primary} onChange={(e) => setPrimary(e.target.value.toUpperCase())} style={{ width: 64, height: 32, padding: 0, border: "1px solid #CBD5E1", borderRadius: 6 }} />
          </label>
          <label>
            <div style={{ fontSize: 12, color: "#64748B", marginBottom: 4 }}>Accent colour (lines)</div>
            <input type="color" value={accent} onChange={(e) => setAccent(e.target.value.toUpperCase())} style={{ width: 64, height: 32, padding: 0, border: "1px solid #CBD5E1", borderRadius: 6 }} />
          </label>
        </div>
        <div>
          <div style={{ fontSize: 12, color: "#64748B", marginBottom: 4 }}>Logo (PNG or JPEG, under 250 KB)</div>
          {logo && <img src={logo} alt="Logo preview" style={{ maxHeight: 48, maxWidth: 200, display: "block", marginBottom: 8, background: "#F8FAFC", padding: 4, borderRadius: 4 }} />}
          <input type="file" accept="image/png,image/jpeg" onChange={(e) => { pickLogo(e.target.files?.[0]); e.target.value = ""; }} />
          {logo && <Button type="link" size="small" onClick={() => setLogo(null)}>Remove logo</Button>}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button type="primary" loading={saving} disabled={!name.trim()} onClick={() => void save()}>Save branding</Button>
          {saved && (
            <Popconfirm title="Go back to the Bid Bison look?" okText="Remove" onConfirm={() => void remove()}>
              <Button danger>Remove</Button>
            </Popconfirm>
          )}
        </div>
      </div>
    </div>
  );
};

export default AgencyBrandingCard;
