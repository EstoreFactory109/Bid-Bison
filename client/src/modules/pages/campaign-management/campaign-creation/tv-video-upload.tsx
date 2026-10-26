import { Alert, Button, Progress, Tag } from "antd";
import { CheckCircleFilled, UploadOutlined } from "@ant-design/icons";
import { useRef, useState } from "react";
import { API_BASE_URL } from "../../../../core/api/endpointConfig";
import { getAuthToken } from "../../../../core/auth/tokenStorage";

export interface TvVideoAsset { asset_id: string; version_id: string; name: string }

const MAX_BYTES = 500 * 1024 * 1024;

/** Allowed lengths (seconds) per marketplace: Amazon's Prime Video list, the strictest one. */
const DURATIONS: Record<string, number[]> = {
  ATVPDKIKX0DER: [15, 30, 45, 60], A2EUQ1WTGCTBG2: [15, 30, 45, 60],
  A1F83G8C2ARO7P: [10, 15, 20, 30, 40, 60], A1PA6795UKMFR9: [10, 15, 20, 30, 40, 60], A13V1IB3VIYZZH: [10, 15, 20, 30, 40, 60],
  APJ6JRA9NG5V4: [10, 15, 20, 30, 40, 60], A1RKKUPIHCS9HS: [10, 15, 20, 30, 40, 60], A2Q3Y263D00KWC: [10, 15, 20, 30, 40, 60],
  A21TJRUUN4KGV: [10, 15, 20, 30, 40, 60],
  A1AM78C64UM0Y8: [15, 20, 30, 40, 60], A39IBJ37TRP1C6: [15, 20, 30, 40, 60],
  A1VC38T7YXB528: [15, 30],
};

/** What the browser can tell without uploading: type, size, length, frame size. */
function readVideo(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => { resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); URL.revokeObjectURL(url); };
    v.onerror = () => { reject(new Error("This browser could not read the video. Make sure it is an MP4 file.")); URL.revokeObjectURL(url); };
    v.src = url;
  });
}

export async function browserVideoErrors(file: File, marketplaceId: string): Promise<string[]> {
  const errors: string[] = [];
  if (!/\.mp4$/i.test(file.name) && file.type !== "video/mp4") errors.push("Sponsored TV needs an MP4 video.");
  if (file.size > MAX_BYTES) errors.push(`The file is ${(file.size / 1048576).toFixed(0)} MB. The most Amazon accepts is 500 MB.`);
  if (errors.length) return errors;
  const m = await readVideo(file).catch((e: Error) => { errors.push(e.message); return null; });
  if (!m) return errors;
  if (m.width < 1920 || m.height < 1080) errors.push(`The video is ${m.width}x${m.height}. Amazon needs at least 1920x1080.`);
  if (m.width && m.height && Math.abs(m.width / m.height - 16 / 9) > 0.01) errors.push(`The video is not 16:9 (it is ${m.width}x${m.height}).`);
  const allowed = DURATIONS[marketplaceId] ?? DURATIONS["ATVPDKIKX0DER"];
  if (!allowed.some((d) => Math.abs(m.duration - d) <= 0.5)) {
    errors.push(`The video is ${m.duration.toFixed(1)} seconds. In this marketplace it must be ${allowed.join(", ")} seconds long.`);
  }
  return errors;
}

/**
 * The Sponsored TV video. Checked in the browser first (nothing is uploaded for a video that
 * fails), then by the server (codec, frame rate, bitrate, sound) before Amazon is called.
 */
export default function TvVideoUpload({ marketplaceId, asins, value, onChange }: {
  marketplaceId: string;
  asins: string[];
  value: TvVideoAsset | null;
  onChange: (v: TvVideoAsset | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);

  const upload = (file: File) => {
    const form = new FormData();
    form.append("video", file);
    form.append("marketplace_id", marketplaceId);
    form.append("asins", asins.join(","));
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}advertising/st/video`);
    const { token } = getAuthToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      setProgress(null);
      let body: any = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      const d = body?.data;
      if (xhr.status === 200 && d?.asset_id) {
        setWarnings(d.warnings ?? []);
        onChange({ asset_id: d.asset_id, version_id: d.version_id, name: file.name });
      } else {
        setErrors(d?.errors?.length ? d.errors : [body?.message || "The video could not be uploaded."]);
        setWarnings(d?.warnings ?? []);
      }
    };
    xhr.onerror = () => { setProgress(null); setErrors(["The upload was interrupted. Check the connection and try again."]); };
    setProgress(0);
    xhr.send(form);
  };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setErrors([]); setWarnings([]); onChange(null);
    setChecking(true);
    const problems = await browserVideoErrors(file, marketplaceId);
    setChecking(false);
    if (problems.length) { setErrors(problems); return; }
    upload(file);
  };

  return (
    <div className="card card-flush mb-5">
      <div className="card-header align-items-center">
        <h3 className="card-title fw-bold">Video</h3>
      </div>
      <div className="card-body pt-0">
        <div className="text-muted fs-7 mb-3">
          MP4, 16:9, at least 1920x1080, up to 500 MB, H.264 video with AAC stereo sound, 23.976 to 29.97 fps,
          {" "}{(DURATIONS[marketplaceId] ?? DURATIONS["ATVPDKIKX0DER"]).join(" / ")} seconds. It is checked before anything is sent to Amazon.
        </div>
        <input ref={input} type="file" accept="video/mp4,.mp4" hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
        {value ? (
          <div className="d-flex align-items-center gap-3">
            <CheckCircleFilled style={{ color: "#50cd89", fontSize: 18 }} />
            <span className="fw-semibold">{value.name}</span>
            <Tag color="green" bordered={false}>Uploaded to Amazon</Tag>
            <Button size="small" onClick={() => input.current?.click()}>Replace</Button>
          </div>
        ) : (
          <Button icon={<UploadOutlined />} loading={checking} disabled={progress !== null} onClick={() => input.current?.click()}>
            {checking ? "Checking the video" : "Choose video"}
          </Button>
        )}
        {progress !== null && <Progress className="mt-3" percent={progress} status="active" />}
        {errors.length > 0 && (
          <Alert className="mt-3" type="error" showIcon message="This video cannot be used" description={<ul className="mb-0 ps-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>} />
        )}
        {warnings.length > 0 && (
          <Alert className="mt-3" type="warning" showIcon description={<ul className="mb-0 ps-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>} />
        )}
      </div>
    </div>
  );
}
