/**
 * "Which strategy should run these campaigns?" Shown when saving would put a campaign in a
 * second switched-on AI strategy, or give an AI strategy and a Rule Book bid rule the same
 * campaign (the server's 409, one strategy per lever). Per campaign: keep it where it is, or
 * move it to what is being saved. A campaign Autopilot runs stays with Autopilot.
 *
 * `useStrategyOwner()` returns `ask(conflict, newName, { allowKeep, newKind })`, a promise of
 * the seller's choice (null = cancelled), and the modal element to render.
 */
import { Alert, Modal, Radio, Tag } from "antd";
import React, { useRef, useState } from "react";
import {
  byCampaign, canMove, choiceOf, conflictOf, isLeverConflict, ownerName,
  type ConflictInfo, type OwnerChoice, type OwnerKind,
} from "./strategy-conflict";

interface Pending {
  info: ConflictInfo;
  newName: string;
  allowKeep: boolean;
  /** What is being saved: an AI strategy (default) or a Rule Book rule. */
  newKind: OwnerKind;
}

/**
 * After a save that may have been refused for an overlap: when it was, ask the seller and
 * re-send once with their choice (`retry(keepElsewhere, takeOver)`; skipped when every
 * campaign stays where it is). Returns the retried result, the original one when there was
 * no conflict, or null when the seller cancelled or nothing was left to save.
 */
export async function withOwnerChoice<T extends { status?: boolean; body?: unknown }>(
  ask: ReturnType<typeof useStrategyOwner>["ask"],
  response: T,
  newName: string,
  campaignIds: string[],
  retry: (keepElsewhere: string[], takeOver: string[]) => Promise<T>,
  opts: { newKind?: OwnerKind } = {},
): Promise<T | null> {
  const conflict = conflictOf(response);
  if (!conflict) return response;
  const choice = await ask(conflict, newName, { newKind: opts.newKind });
  if (!choice) return null;
  if (!campaignIds.some((id) => !choice.keepElsewhere.includes(id))) return null;
  return retry(choice.keepElsewhere, choice.takeOver);
}

export function useStrategyOwner() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [move, setMove] = useState<Set<string>>(new Set());
  const resolver = useRef<((c: OwnerChoice | null) => void) | null>(null);

  const ask = (info: ConflictInfo, newName: string, opts: { allowKeep?: boolean; newKind?: OwnerKind } = {}): Promise<OwnerChoice | null> =>
    new Promise((resolve) => {
      resolver.current = resolve;
      setMove(new Set());
      setPending({ info, newName, allowKeep: opts.allowKeep !== false, newKind: opts.newKind ?? "strategy" });
    });

  const finish = (c: OwnerChoice | null) => {
    resolver.current?.(c);
    resolver.current = null;
    setPending(null);
  };

  const rows = pending ? byCampaign(pending.info.conflicts) : [];
  const movable = rows.filter(canMove);
  // Without "keep", every campaign must be movable and moves.
  const blockedAll = !!pending && !pending.allowKeep && movable.length < rows.length;
  // A Rule Book rule on either side: the question is who sets the bids, worded that way.
  const lever = !!pending && isLeverConflict(pending.info.conflicts, pending.newKind);
  const holderText = (r: (typeof rows)[number]) =>
    r.holders.map((h) => (lever ? ownerName(h) : h.strategy_name)).join(", ");

  const modal = (
    <Modal
      open={!!pending}
      title={lever ? "These campaigns already have their bids set" : "These campaigns already have an AI strategy"}
      okText={pending?.allowKeep ? "Save with these choices" : "Move them here"}
      okButtonProps={{ disabled: blockedAll }}
      onOk={() => finish(choiceOf(rows, pending?.allowKeep ? move : new Set(rows.map((r) => r.campaign_id))))}
      onCancel={() => finish(null)}
      destroyOnClose
      width={640}
      // Above a react-bootstrap modal (z-index 1055) such as the Rule Book form.
      zIndex={1100}
    >
      {lever ? (
        <p>
          Only one thing should set a campaign's bids: an AI strategy and a Rule Book bid rule on the same
          campaign work against each other. Choose which should control each campaign's bids.
          Rules for search terms, budgets and stock can still run alongside.
        </p>
      ) : (
        <p>
          Two strategies on one campaign work against each other: one raises a bid the other lowers.
          Choose which strategy should run each campaign.
        </p>
      )}
      {blockedAll && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message="Autopilot runs some of these campaigns. Bid Bison does not take campaigns out of Autopilot, because its next plan would put them back. Leave their products out of Autopilot on the Autopilot page first."
        />
      )}
      <div style={{ maxHeight: 360, overflowY: "auto" }}>
        {rows.map((r) => {
          const holder = holderText(r);
          return (
            <div key={r.campaign_id} style={{ padding: "8px 0", borderBottom: "1px solid #f0f0f0" }}>
              <div style={{ fontWeight: 600, wordBreak: "break-word" }}>{r.campaign_name}</div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>
                {lever ? `Its bids are set by ${holder} now. Which should control its bids?` : `Now run by ${holder}`}
                {r.holders.some((h) => h.autopilot) && <Tag color="purple" style={{ marginLeft: 6 }}>Autopilot</Tag>}
              </div>
              {pending?.allowKeep && (
                canMove(r) ? (
                  <Radio.Group
                    size="small"
                    value={move.has(r.campaign_id) ? "move" : "keep"}
                    onChange={(e) => {
                      const next = new Set(move);
                      if (e.target.value === "move") next.add(r.campaign_id); else next.delete(r.campaign_id);
                      setMove(next);
                    }}
                  >
                    <Radio value="keep">Keep in {holder}</Radio>
                    <Radio value="move">Move to {pending.newName}</Radio>
                  </Radio.Group>
                ) : (
                  <span style={{ fontSize: 12 }}>Stays with Autopilot and is left out of {pending.newName}.</span>
                )
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );

  return { ask, modal };
}
