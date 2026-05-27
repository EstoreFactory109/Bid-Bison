import React, { useContext, useRef, useState } from "react";
import styled from "styled-components";
import { GlobalContext } from "../../../../commonContext";
import {
  DisplayNotification,
  PhotoUrl,
  configMarketplaceObj,
} from "../../../../config";
import { Select } from "antd";
import { MakeApiCall } from "../../../../apis/make-api-call";

/* ─── Scoped styles ────────────────────────────────────────────────────────── */
const ProfileOuter = styled.div`
  max-width: 860px;
  margin: 0 auto;

  /* ── Page header ──────────────────────────────────────────────── */
  .profile-page-header {
    background: linear-gradient(
      135deg,
      var(--color-primary) 0%,
      var(--color-primary-active) 100%
    );
    border-radius: 12px 12px 0 0;
    padding: 20px 24px;
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .profile-page-header-icon {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    color: #fff;
    flex-shrink: 0;
  }
  .profile-page-header-title {
    font-size: 15px;
    font-weight: 700;
    margin: 0;
    color: #fff;
    line-height: 1.2;
  }
  .profile-page-header-sub {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.78);
    margin: 2px 0 0;
  }

  /* ── Body card ────────────────────────────────────────────────── */
  .profile-body-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-top: none;
    border-radius: 0 0 12px 12px;
    padding: 24px;
    margin-bottom: 16px;
  }

  /* ── Upload zone ──────────────────────────────────────────────── */
  .upload-label {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--color-text-muted);
    margin-bottom: 10px;
  }
  .upload-zone {
    border: 1.5px dashed var(--color-border-strong);
    border-radius: 10px;
    padding: 28px 24px 22px;
    text-align: center;
    cursor: pointer;
    transition: border-color 0.2s, background 0.2s;
    margin-bottom: 24px;
  }
  .upload-zone:hover {
    border-color: var(--color-primary);
    background: var(--color-primary-soft);
  }
  .upload-avatar-img {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    object-fit: cover;
    border: 2px solid var(--color-primary);
    margin: 0 auto 12px;
    display: block;
  }
  .upload-avatar-initials {
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--color-primary);
    color: #fff;
    font-size: 24px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0 auto 12px;
  }
  .upload-icon {
    font-size: 22px;
    color: var(--color-text-muted);
    margin-bottom: 8px;
  }
  .upload-hint {
    font-size: 13px;
    color: var(--color-text-muted);
    margin-bottom: 12px;
  }
  .upload-choose-btn {
    display: inline-block;
    padding: 6px 18px;
    background: var(--color-surface-raised);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    font-size: 13px;
    font-weight: 500;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition: background 0.2s, border-color 0.2s, color 0.2s;
  }
  .upload-choose-btn:hover {
    background: var(--color-hover-bg);
    border-color: var(--color-border-strong);
    color: var(--color-text-primary);
  }

  /* ── Form grid ────────────────────────────────────────────────── */
  .profile-form-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 16px;
  }
  @media (max-width: 600px) {
    .profile-form-grid { grid-template-columns: 1fr; }
  }

  /* ── Individual field ─────────────────────────────────────────── */
  .field-label {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--color-text-muted);
    margin-bottom: 6px;
  }
  .field-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--color-surface-raised);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    padding: 0 10px 0 12px;
    transition: border-color 0.2s, box-shadow 0.2s;
    height: 42px;
  }
  .field-wrap:focus-within {
    border-color: var(--color-primary);
    box-shadow: 0 0 0 3px var(--color-primary-soft);
  }
  .field-wrap.readonly:focus-within {
    border-color: var(--color-border);
    box-shadow: none;
  }
  .field-icon {
    color: var(--color-text-muted);
    font-size: 13px;
    flex-shrink: 0;
    width: 16px;
    text-align: center;
  }
  .field-input {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--color-text-primary);
    font-size: 13px;
    font-weight: 500;
    padding: 0;
    outline: none;
    min-width: 0;
    height: 100%;
  }
  .field-input::placeholder {
    color: var(--color-text-disabled);
    font-weight: 400;
  }
  .field-input:read-only {
    color: var(--color-text-secondary);
    cursor: default;
  }
  .field-eye-btn {
    background: none;
    border: none;
    padding: 4px;
    cursor: pointer;
    color: var(--color-text-muted);
    border-radius: 4px;
    display: flex;
    align-items: center;
    transition: color 0.15s;
    flex-shrink: 0;
  }
  .field-eye-btn:hover { color: var(--color-text-primary); }

  /* ── Section divider ──────────────────────────────────────────── */
  .section-divider {
    height: 1px;
    background: var(--color-border);
    margin: 22px 0;
  }

  /* ── Action row ───────────────────────────────────────────────── */
  .form-action-row {
    display: flex;
    justify-content: flex-end;
    margin-top: 20px;
  }
  .btn-primary-action {
    background: var(--color-primary);
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 10px 22px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    transition: background 0.2s, box-shadow 0.2s;
    box-shadow: 0 2px 8px rgba(229, 72, 77, 0.22);
  }
  .btn-primary-action:hover:not(:disabled) {
    background: var(--color-primary-hover);
    box-shadow: 0 4px 14px rgba(229, 72, 77, 0.32);
  }
  .btn-primary-action:disabled {
    opacity: 0.62;
    cursor: not-allowed;
  }

  /* ── Secondary card (password / marketplace) ──────────────────── */
  .profile-section-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    padding: 24px;
    margin-bottom: 16px;
  }

  /* ── Password section header ──────────────────────────────────── */
  .pw-header {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    margin-bottom: 20px;
  }
  .pw-avatar {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    background: var(--color-primary);
    color: #fff;
    font-size: 17px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .pw-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--color-text-primary);
    margin: 0 0 2px;
    line-height: 1.3;
  }
  .pw-sub {
    font-size: 12px;
    color: var(--color-text-muted);
    margin: 0;
  }

  /* ── Marketplace row ──────────────────────────────────────────── */
  .mkt-label {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--color-text-muted);
    margin-bottom: 12px;
  }
  .mkt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .mkt-info {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .mkt-flag { height: 24px; width: auto; }
  .mkt-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--color-text-primary);
  }
  .mkt-id {
    font-size: 12px;
    color: var(--color-text-muted);
  }
  .btn-secondary-action {
    background: var(--color-surface-raised);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    padding: 8px 16px;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-secondary);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: background 0.2s, border-color 0.2s, color 0.2s;
    white-space: nowrap;
  }
  .btn-secondary-action:hover {
    background: var(--color-hover-bg);
    border-color: var(--color-border-strong);
    color: var(--color-text-primary);
  }
`;

/* ─── Component ────────────────────────────────────────────────────────────── */
const Profile = () => {
  const contextValue = useContext(GlobalContext);
  const userData = JSON.parse(contextValue?.data?.user_data || "{}");

  /* ── Marketplace state (existing, unchanged) ──────────────────── */
  const [isMarketplaceLoading, setIsMarketplaceLoading] = useState(false);
  const [isUpdateMarketplace, setIsUpdateMarketplace] = useState(false);
  const [selectedMarketplace, setSelectedMarketplace] = useState(
    contextValue?.data?.primary_marketplace || null
  );

  /* ── Profile edit state ───────────────────────────────────────── */
  const nameParts = (userData?.name || "").split(" ");
  const [firstName, setFirstName] = useState(nameParts[0] || "");
  const [lastName, setLastName] = useState(nameParts.slice(1).join(" ") || "");
  const [phone, setPhone] = useState(userData?.contact_no || "");
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  /* ── Password state ───────────────────────────────────────────── */
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  /* ── Existing marketplace handler (unchanged) ─────────────────── */
  const UpdatePrimaryMarketplace = async (data) => {
    const response = await MakeApiCall(
      `user/default-marketplace`,
      "put",
      data,
      true
    );
    if (response?.status) {
      const defaultMkt =
        (response?.data as Record<string, string> | null)?.default_marketplace ||
        null;
      DisplayNotification("success", "Success", response?.message);
      contextValue?.updateCommonGlobalVal({
        primary_marketplace: defaultMkt,
      });
      localStorage.setItem("primary_marketplace", defaultMkt);
      setSelectedMarketplace(defaultMkt);
      setIsMarketplaceLoading(false);
      setIsUpdateMarketplace(false);
    } else {
      DisplayNotification("error", "Error", response?.message);
      setSelectedMarketplace(contextValue?.data?.primary_marketplace || null);
      setIsMarketplaceLoading(false);
      setIsUpdateMarketplace(false);
    }
  };

  /* ── Save profile ─────────────────────────────────────────────── */
  const handleSaveProfile = async () => {
    if (!firstName.trim()) {
      DisplayNotification("error", "Error", "First name is required");
      return;
    }
    const name = [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
    setIsSavingProfile(true);
    const response = await MakeApiCall(
      "user/update-profile",
      "put",
      { name, contact_no: phone },
      true
    );
    if (response?.status) {
      DisplayNotification(
        "success",
        "Success",
        response?.message || "Profile updated successfully"
      );
      const updated = { ...userData, name, contact_no: phone };
      contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(updated) });
      localStorage.setItem("user_data", JSON.stringify(updated));
    } else {
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Failed to update profile"
      );
    }
    setIsSavingProfile(false);
  };

  /* ── Change password ──────────────────────────────────────────── */
  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      DisplayNotification("error", "Error", "Please fill in all password fields");
      return;
    }
    if (newPassword !== confirmPassword) {
      DisplayNotification("error", "Error", "New passwords do not match");
      return;
    }
    if (newPassword.length < 6) {
      DisplayNotification("error", "Error", "Password must be at least 6 characters");
      return;
    }
    setIsUpdatingPassword(true);
    const response = await MakeApiCall(
      "user/change-password",
      "put",
      { current_password: currentPassword, new_password: newPassword },
      true
    );
    if (response?.status) {
      DisplayNotification(
        "success",
        "Success",
        response?.message || "Password changed successfully"
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } else {
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Failed to change password"
      );
    }
    setIsUpdatingPassword(false);
  };

  const userInitial = (userData?.name || "U").charAt(0).toUpperCase();

  return (
    <ProfileOuter>
      {/* ── Page header ─────────────────────────────────────────── */}
      <div className="profile-page-header">
        <div className="profile-page-header-icon">
          <i className="fas fa-user-circle" />
        </div>
        <div>
          <p className="profile-page-header-title">Profile Details</p>
          <p className="profile-page-header-sub">
            Manage your personal information and account settings
          </p>
        </div>
      </div>

      {/* ── Main body card ────────────────────────────────────────── */}
      <div className="profile-body-card">

        {/* Avatar / upload */}
        <div className="upload-label">Upload</div>
        <div className="upload-zone" onClick={() => fileInputRef.current?.click()}>
          {userData?.photo ? (
            <img
              src={`${PhotoUrl}${userData.photo}`}
              alt="Profile"
              className="upload-avatar-img"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <div className="upload-avatar-initials">{userInitial}</div>
          )}
          <div className="upload-icon">
            <i className="fas fa-cloud-upload-alt" />
          </div>
          <div className="upload-hint">Drag &amp; drop to upload or</div>
          <span className="upload-choose-btn">Choose File</span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/jpg"
            style={{ display: "none" }}
            onChange={() => {
              /* TODO: wire to file-upload API once endpoint is available */
            }}
          />
        </div>

        {/* Form fields — 2-column grid */}
        <div className="profile-form-grid">

          {/* First Name */}
          <div>
            <div className="field-label">First Name</div>
            <div className="field-wrap">
              <span className="field-icon"><i className="fas fa-user" /></span>
              <input
                className="field-input"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="First name"
              />
            </div>
          </div>

          {/* Last Name */}
          <div>
            <div className="field-label">Last Name</div>
            <div className="field-wrap">
              <span className="field-icon"><i className="fas fa-user" /></span>
              <input
                className="field-input"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last name"
              />
            </div>
          </div>

          {/* Phone */}
          <div>
            <div className="field-label">Phone</div>
            <div className="field-wrap">
              <span className="field-icon"><i className="fas fa-phone" /></span>
              <input
                className="field-input"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Phone number"
              />
            </div>
          </div>

          {/* Email (read-only) */}
          <div>
            <div className="field-label">Email</div>
            <div className="field-wrap readonly">
              <span className="field-icon"><i className="fas fa-envelope" /></span>
              <input
                className="field-input"
                type="email"
                value={userData?.email || ""}
                readOnly
                placeholder="Email address"
              />
            </div>
          </div>

        </div>

        {/* Save Information */}
        <div className="form-action-row">
          <button
            className="btn-primary-action"
            onClick={handleSaveProfile}
            disabled={isSavingProfile}
          >
            {isSavingProfile ? (
              <>
                <span className="spinner-border spinner-border-sm" role="status" />
                Saving…
              </>
            ) : (
              <>
                <i className="fas fa-user" />
                Save Information
              </>
            )}
          </button>
        </div>
      </div>

      {/* ── Password card ──────────────────────────────────────────── */}
      <div className="profile-section-card">
        <div className="pw-header">
          <div className="pw-avatar">{userInitial}</div>
          <div>
            <p className="pw-title">Update Your Password</p>
            <p className="pw-sub">Set a new password for your account</p>
          </div>
        </div>

        {/* Current password — full width */}
        <div style={{ marginBottom: 16 }}>
          <div className="field-label">Current Password</div>
          <div className="field-wrap">
            <span className="field-icon"><i className="fas fa-lock" /></span>
            <input
              className="field-input"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Enter current password"
            />
          </div>
        </div>

        {/* New + Confirm — 2-column */}
        <div className="profile-form-grid">
          <div>
            <div className="field-label">New Password</div>
            <div className="field-wrap">
              <span className="field-icon"><i className="fas fa-lock" /></span>
              <input
                className="field-input"
                type={showNewPw ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password"
              />
              <button
                type="button"
                className="field-eye-btn"
                onClick={() => setShowNewPw((v) => !v)}
              >
                <i className={`fas ${showNewPw ? "fa-eye-slash" : "fa-eye"}`} />
              </button>
            </div>
          </div>

          <div>
            <div className="field-label">Confirm Password</div>
            <div className="field-wrap">
              <span className="field-icon"><i className="fas fa-lock" /></span>
              <input
                className="field-input"
                type={showConfirmPw ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
              />
              <button
                type="button"
                className="field-eye-btn"
                onClick={() => setShowConfirmPw((v) => !v)}
              >
                <i className={`fas ${showConfirmPw ? "fa-eye-slash" : "fa-eye"}`} />
              </button>
            </div>
          </div>
        </div>

        <div className="form-action-row">
          <button
            className="btn-primary-action"
            onClick={handleChangePassword}
            disabled={isUpdatingPassword}
          >
            {isUpdatingPassword ? (
              <>
                <span className="spinner-border spinner-border-sm" role="status" />
                Updating…
              </>
            ) : (
              <>
                <i className="fas fa-key" />
                Update Password
              </>
            )}
          </button>
        </div>
      </div>

      {/* ── Primary Marketplace card ──────────────────────────────── */}
      <div className="profile-section-card">
        <div className="mkt-label">Primary Marketplace</div>

        {isUpdateMarketplace ? (
          <div className="d-flex align-items-center gap-3 flex-wrap">
            <Select
              variant="filled"
              size="large"
              style={{ width: 240 }}
              options={Object.entries(configMarketplaceObj)?.map(([key, val]) => ({
                label: (
                  <>
                    <img
                      src={`/assets/media/domainImage/${key}.png`}
                      style={{ height: "18px", marginRight: "8px" }}
                      loading="lazy"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src =
                          "/assets/media/domainImage/red-flag.png";
                      }}
                    />
                    {val as string}
                  </>
                ),
                value: key,
              }))}
              value={selectedMarketplace}
              onChange={(e) => {
                setIsMarketplaceLoading(true);
                UpdatePrimaryMarketplace({ marketplace_id: e });
              }}
              loading={isMarketplaceLoading}
              disabled={isMarketplaceLoading}
            />
            <button
              className="btn-secondary-action"
              onClick={() => setIsUpdateMarketplace(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="mkt-row">
            <div className="mkt-info">
              <img
                src={`/assets/media/domainImage/${contextValue?.data?.primary_marketplace}.png`}
                className="mkt-flag"
                loading="lazy"
                onError={(e) => {
                  (e.target as HTMLImageElement).src =
                    "/assets/media/domainImage/red-flag.png";
                }}
              />
              <span className="mkt-name">
                {configMarketplaceObj[contextValue?.data?.primary_marketplace]}
              </span>
              <span className="mkt-id">
                — {contextValue?.data?.primary_marketplace}
              </span>
            </div>
            <button
              className="btn-secondary-action"
              onClick={() => setIsUpdateMarketplace(true)}
            >
              <i className="fas fa-edit" />
              Change
            </button>
          </div>
        )}
      </div>
    </ProfileOuter>
  );
};

export default Profile;
