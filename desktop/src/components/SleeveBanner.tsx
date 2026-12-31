import React, { useState } from "react";
import { Layers } from "lucide-react";
import type { AccountConfig, SleeveSummary } from "../types";

interface Props {
  account: AccountConfig;
  sleeve: SleeveSummary | null;
  onUpdateBudget: (nextBudgetUsd: number) => Promise<void>;
}

const fmtUsd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export const SleeveBanner: React.FC<Props> = ({ account, sleeve, onUpdateBudget }) => {
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState("");
  const [savingBudget, setSavingBudget] = useState(false);

  const handleSave = async () => {
    const val = Number(budgetDraft);
    if (!Number.isFinite(val) || val < 100) return;
    setSavingBudget(true);
    try {
      await onUpdateBudget(val);
      setEditingBudget(false);
    } finally {
      setSavingBudget(false);
    }
  };

  return (
    <div
      className="banner-privacy"
      style={{
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 12,
        borderColor: "rgba(56, 189, 248, 0.35)",
        background: "rgba(56, 189, 248, 0.08)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, color: "#93c5fd" }}>
          <Layers size={15} /> Dedicated EasyBasket Sleeve (Virtual Sub-Account)
          <span className="badge badge-blue">
            Budget: {fmtUsd(account.sleeveCashBudgetUsd ?? 0)}
          </span>
          {sleeve?.sleeveTag && (
            <span className="badge badge-muted">Tag: eb_s_{sleeve.sleeveTag}</span>
          )}
        </div>
        <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>
          EasyBasket only manages shares bought inside this sleeve and leaves all outside Alpaca holdings
          {sleeve && sleeve.untouchedExternalValueUsd > 0
            ? ` (${fmtUsd(sleeve.untouchedExternalValueUsd)} across ${sleeve.untouchedExternalTickers.length} ticker(s))`
            : ""}{" "}
          and excess cash completely untouched.
          {sleeve && sleeve.overlappingExternalTickers.length > 0 && (
            <>
              {" "}
              <strong style={{ color: "#fbbf24" }}>
                FIFO Overlap Guard active on {sleeve.overlappingExternalTickers.slice(0, 6).join(", ")}
                {sleeve.overlappingExternalTickers.length > 6
                  ? ` +${sleeve.overlappingExternalTickers.length - 6} more`
                  : ""}
              </strong>{" "}
              (protected from TLH sells so your older manual Alpaca lots aren&rsquo;t depleted).
            </>
          )}
        </div>
      </div>

      {editingBudget ? (
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            type="number"
            min={100}
            step={100}
            value={budgetDraft}
            onChange={(e) => setBudgetDraft(e.target.value)}
            style={{ width: 120, padding: "6px 8px", fontSize: 12.5 }}
          />
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: "6px 10px", fontSize: 12 }}
            disabled={savingBudget}
            onClick={handleSave}
          >
            {savingBudget ? "Saving..." : "Save"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: "6px 10px", fontSize: 12 }}
            onClick={() => setEditingBudget(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-secondary"
          style={{ padding: "6px 11px", fontSize: 12, flexShrink: 0 }}
          onClick={() => {
            setBudgetDraft(String(account.sleeveCashBudgetUsd ?? 25000));
            setEditingBudget(true);
          }}
        >
          Adjust Budget
        </button>
      )}
    </div>
  );
};
