import React, { useEffect, useState } from "react";
import { Bug, CheckCircle2, MessageSquare, MessageSquarePlus, Send, Sparkles, X } from "lucide-react";
import { formatUserError } from "../utils/formatError";
import type { FeedbackCategory, FeedbackItem } from "../types";

interface Props {
  activeBenchmark?: string;
  activeBrokerType?: string;
  onClose: () => void;
}

const CATEGORIES: Array<{
  id: FeedbackCategory;
  label: string;
  icon: React.ReactNode;
  placeholderTitle: string;
  placeholderDetails: string;
}> = [
  {
    id: "FEATURE_REQUEST",
    label: "Feature Request",
    icon: <Sparkles size={14} />,
    placeholderTitle: "e.g. Support tax-budgeted trimming or Schwab integration",
    placeholderDetails:
      "Describe the feature you'd like to see and how it would improve your direct-indexing or tax-loss harvesting workflow...",
  },
  {
    id: "BUG_REPORT",
    label: "Report a Bug",
    icon: <Bug size={14} />,
    placeholderTitle: "e.g. Modal buttons clipped when expanding settings",
    placeholderDetails:
      "What happened, what did you expect to happen, and what steps reproduce the issue?",
  },
  {
    id: "GENERAL",
    label: "General Feedback",
    icon: <MessageSquare size={14} />,
    placeholderTitle: "e.g. Thoughts on the portfolio view or UX",
    placeholderDetails: "Share any feedback, ideas, or questions about EasyBasket...",
  },
];

export const FeedbackModal: React.FC<Props> = ({ activeBenchmark, activeBrokerType, onClose }) => {
  const [category, setCategory] = useState<FeedbackCategory>("FEATURE_REQUEST");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<FeedbackItem | null>(null);
  const [recentItems, setRecentItems] = useState<FeedbackItem[]>([]);

  useEffect(() => {
    window.easybasket
      .listFeedback()
      .then((res) => setRecentItems(res.feedback || []))
      .catch(() => {});
  }, []);

  const activeCat = CATEGORIES.find((c) => c.id === category) || CATEGORIES[0];

  const handleCategoryChange = (next: FeedbackCategory) => {
    setCategory(next);
    if (next === "BUG_REPORT") {
      setIncludeDiagnostics(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim() || !details.trim()) {
      setError("Please fill in both a summary title and details.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await window.easybasket.submitFeedback({
        category,
        title: title.trim(),
        details: details.trim(),
        includeDiagnostics,
        context: includeDiagnostics
          ? {
              activeBenchmark: activeBenchmark || null,
              activeBrokerType: activeBrokerType || null,
            }
          : undefined,
      });
      setSubmitted(res.feedback);
      setRecentItems((prev) => [res.feedback, ...prev]);
      setTitle("");
      setDetails("");
    } catch (err) {
      setError(formatUserError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-panel" style={{ maxWidth: 580 }}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <MessageSquarePlus size={18} color="#34d399" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>Send Feedback</div>
              <div style={{ fontSize: 12, color: "var(--muted)" }}>
                Suggest a feature or report a bug directly from EasyBasket
              </div>
            </div>
          </div>
          <button className="btn btn-secondary" onClick={onClose} style={{ padding: 6 }}>
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            {error && <div className="banner-danger">{error}</div>}

            {submitted ? (
              <div className="banner-privacy" style={{ flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, color: "#34d399" }}>
                  <CheckCircle2 size={18} /> Thanks! Your{" "}
                  {submitted.category === "BUG_REPORT"
                    ? "bug report"
                    : submitted.category === "FEATURE_REQUEST"
                      ? "feature request"
                      : "feedback"}{" "}
                  has been recorded.
                </div>
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                  Reference ID: <code>{submitted.id.slice(0, 8)}</code> ·{" "}
                  {submitted.syncedToCloud
                    ? "Synced to EasyBasket cloud inbox."
                    : "Saved locally on your desktop (will be available in your feedback history)."}
                </div>
                <div style={{ marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: 12, padding: "6px 12px" }}
                    onClick={() => setSubmitted(null)}
                  >
                    Submit Another
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label className="field-label">Category</label>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                    {CATEGORIES.map((c) => {
                      const active = category === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => handleCategoryChange(c.id)}
                          className={`btn ${active ? "btn-primary" : "btn-secondary"}`}
                          style={{
                            padding: "8px 10px",
                            fontSize: 12.5,
                            justifyContent: "center",
                          }}
                        >
                          {c.icon} {c.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="field-label">Summary</label>
                  <input
                    type="text"
                    required
                    maxLength={200}
                    placeholder={activeCat.placeholderTitle}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>

                <div>
                  <label className="field-label">Details</label>
                  <textarea
                    required
                    rows={5}
                    maxLength={8000}
                    placeholder={activeCat.placeholderDetails}
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                  />
                </div>

                <label
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    fontSize: 12.5,
                    color: "var(--muted)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={includeDiagnostics}
                    onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                    style={{ width: 15, height: 15, marginTop: 2, flexShrink: 0 }}
                  />
                  <span>
                    Include non-sensitive diagnostic info (app version, OS platform, active basket &amp; broker
                    type — <strong>never</strong> includes API keys, balances, or holdings)
                  </span>
                </label>
              </>
            )}

            {recentItems.length > 0 && (
              <div
                style={{
                  borderTop: "1px solid var(--border)",
                  paddingTop: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                  Your Recent Submissions ({recentItems.length})
                </div>
                {recentItems.slice(0, 4).map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      padding: "7px 10px",
                      borderRadius: 8,
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      <span
                        className={`badge ${item.category === "BUG_REPORT" ? "badge-danger" : item.category === "FEATURE_REQUEST" ? "badge-emerald" : "badge-blue"}`}
                        style={{ marginRight: 7 }}
                      >
                        {item.category === "BUG_REPORT"
                          ? "Bug"
                          : item.category === "FEATURE_REQUEST"
                            ? "Feature"
                            : "General"}
                      </span>
                      <span style={{ fontWeight: 600 }}>{item.title}</span>
                    </div>
                    <span style={{ fontSize: 11, color: "var(--muted)", flexShrink: 0 }}>
                      {item.createdAt.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              {submitted ? "Close" : "Cancel"}
            </button>
            {!submitted && (
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                <Send size={14} /> {submitting ? "Sending..." : "Submit Feedback"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
