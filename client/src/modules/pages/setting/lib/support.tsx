import React, { useState } from "react";
import { Form, Input, Button } from "antd";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../../config";

const { TextArea } = Input;

const Support = () => {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const userData = safeJsonParse(localStorage.getItem("user_data"), {});
  const userEmail = userData?.email ?? "";
  const userName = userData?.name ?? "";

  const handleSubmit = async (values: { subject: string; message: string }) => {
    setLoading(true);
    const response = await MakeApiCall(
      "support/contact",
      "post",
      { subject: values.subject, message: values.message },
      true
    );
    setLoading(false);
    if (response?.status) {
      setSent(true);
      form.resetFields();
    } else {
      DisplayNotification("error", "Error", response?.message ?? "Failed to send message.");
    }
  };

  return (
    <div style={{ maxWidth: 640, margin: "0 auto", padding: "8px 0 40px" }}>
      {/* Header */}
      <div style={{ marginBottom: 32 }}>
        <h2
          style={{
            fontSize: 22,
            fontWeight: 700,
            color: "var(--bs-heading-color, #fff)",
            margin: "0 0 8px",
          }}
        >
          Contact Support
        </h2>
        <p style={{ margin: 0, fontSize: 14, color: "var(--bs-text-muted, #9197a3)", lineHeight: 1.6 }}>
          Have a question or issue? Fill in the form below and our team will get back to you.
        </p>
      </div>

      {/* Success state */}
      {sent ? (
        <div
          style={{
            background: "var(--bs-card-bg, #1e2130)",
            border: "1px solid var(--bs-border-color, #2d3040)",
            borderRadius: 10,
            padding: "40px 32px",
            textAlign: "center",
          }}
        >
          <div
            style={{
              width: 60,
              height: 60,
              borderRadius: "50%",
              background: "#12B76A",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              margin: "0 auto 20px",
            }}
          >
            <svg width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M5 14.5L11 21L23 9" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <h3 style={{ fontSize: 18, fontWeight: 700, color: "var(--bs-heading-color, #fff)", margin: "0 0 8px" }}>
            Message Sent!
          </h3>
          <p style={{ fontSize: 14, color: "var(--bs-text-muted, #9197a3)", margin: "0 0 24px", lineHeight: 1.6 }}>
            We received your message and will respond to <strong style={{ color: "var(--bs-heading-color, #fff)" }}>{userEmail}</strong> as soon as possible.
          </p>
          <Button
            onClick={() => setSent(false)}
            style={{
              background: "transparent",
              border: "1px solid var(--bs-border-color, #2d3040)",
              color: "var(--bs-text-muted, #9197a3)",
              borderRadius: 8,
              height: 38,
              fontSize: 13,
            }}
          >
            Send Another Message
          </Button>
        </div>
      ) : (
        <div
          style={{
            background: "var(--bs-card-bg, #1e2130)",
            border: "1px solid var(--bs-border-color, #2d3040)",
            borderRadius: 10,
            padding: "32px",
          }}
        >
          {/* From field (read-only) */}
          <div style={{ marginBottom: 24 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.7px",
                textTransform: "uppercase",
                color: "var(--bs-text-muted, #9197a3)",
                marginBottom: 8,
              }}
            >
              From
            </div>
            <div
              style={{
                background: "var(--bs-input-bg, #141824)",
                border: "1px solid var(--bs-border-color, #2d3040)",
                borderRadius: 8,
                padding: "10px 14px",
                fontSize: 14,
                color: "var(--bs-heading-color, #fff)",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span style={{ fontSize: 16 }}>👤</span>
              <span>
                {userName && <strong style={{ marginRight: 6 }}>{userName}</strong>}
                <span style={{ color: "var(--bs-text-muted, #9197a3)" }}>{userEmail}</span>
              </span>
            </div>
          </div>

          <Form form={form} layout="vertical" onFinish={handleSubmit} requiredMark={false}>
            <Form.Item
              name="subject"
              label={
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    letterSpacing: "0.7px",
                    textTransform: "uppercase",
                    color: "var(--bs-text-muted, #9197a3)",
                  }}
                >
                  Subject
                </span>
              }
              rules={[{ required: true, message: "Please enter a subject" }]}
            >
              <Input
                placeholder="e.g. Dashboard data not loading"
                style={{ borderRadius: 8, height: 42, fontSize: 14 }}
              />
            </Form.Item>

            <Form.Item
              name="message"
              label={
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    letterSpacing: "0.7px",
                    textTransform: "uppercase",
                    color: "var(--bs-text-muted, #9197a3)",
                  }}
                >
                  Message
                </span>
              }
              rules={[
                { required: true, message: "Please enter your message" },
                { min: 10, message: "Message must be at least 10 characters" },
              ]}
            >
              <TextArea
                placeholder="Describe your issue or question in detail..."
                rows={6}
                style={{ borderRadius: 8, fontSize: 14, resize: "vertical" }}
              />
            </Form.Item>

            <Form.Item style={{ marginBottom: 0, marginTop: 8 }}>
              <Button
                type="primary"
                htmlType="submit"
                loading={loading}
                style={{
                  height: 42,
                  paddingInline: 32,
                  borderRadius: 8,
                  fontSize: 14,
                  fontWeight: 600,
                  background: "#E5484D",
                  borderColor: "#E5484D",
                }}
              >
                Send Message
              </Button>
            </Form.Item>
          </Form>
        </div>
      )}
    </div>
  );
};

export default Support;
