"use client";

import { useId } from "react";
import { FEATURE_ICONS, LIMITS, contentKey, type FaqDraft, type FeatureCardDraft, type Problems } from "./model";
import styles from "./Publisher.module.css";

/**
 * ADR-080: the Product Publisher's editors for the product page's "What you
 * get" cards and its "Questions before you buy" - as many as the product needs
 * (up to the server's bounds), added, removed and reordered in place. Saved with
 * the product; both Stores show them at once.
 */

function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

const ICON_LABEL: Record<string, string> = {
  "": "Tick",
  customers: "Customers",
  users: "People",
  chart: "Chart",
  board: "Board",
  book: "Book",
  headset: "Support",
  box: "Box",
  megaphone: "Megaphone",
  wallet: "Wallet",
  cart: "Cart",
  cog: "Settings",
  calendar: "Calendar",
  shield: "Shield",
};

export function FeatureCardsEditor({
  cards,
  problems,
  busy,
  onChange,
}: {
  cards: FeatureCardDraft[];
  problems: Problems;
  busy: boolean;
  onChange: (cards: FeatureCardDraft[]) => void;
}) {
  const id = useId();
  const set = (i: number, patch: Partial<FeatureCardDraft>) => onChange(cards.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <fieldset className={styles.group}>
      <legend>What you get (feature cards)</legend>
      <p className="w360-hint">
        The product page&apos;s feature cards: a title and one line each. Without cards, the key features above are shown as titles. Up to {LIMITS.featureCards}.
      </p>
      {cards.length > 0 && (
        <ol className={styles.contentList}>
          {cards.map((c, i) => (
            <li key={c.key} className={styles.contentItem}>
              <div className={styles.contentFields}>
                <label className="w360-label" htmlFor={`${id}-t-${i}`}>
                  Title
                </label>
                <input
                  id={`${id}-t-${i}`}
                  className="w360-input"
                  value={c.title}
                  maxLength={LIMITS.featureTitle}
                  disabled={busy}
                  placeholder="e.g. Sales pipeline"
                  aria-invalid={problems[`featureCards.${i}`] ? true : undefined}
                  onChange={(e) => set(i, { title: e.target.value })}
                />
                <label className="w360-label" htmlFor={`${id}-d-${i}`}>
                  Description
                </label>
                <input
                  id={`${id}-d-${i}`}
                  className="w360-input"
                  value={c.description}
                  maxLength={LIMITS.featureText}
                  disabled={busy}
                  placeholder="e.g. Drag deals across stages from lead to won."
                  onChange={(e) => set(i, { description: e.target.value })}
                />
                <label className="w360-label" htmlFor={`${id}-i-${i}`}>
                  Icon
                </label>
                <select id={`${id}-i-${i}`} className="w360-input" value={c.icon} disabled={busy} onChange={(e) => set(i, { icon: e.target.value })}>
                  {FEATURE_ICONS.map((key) => (
                    <option key={key} value={key}>
                      {ICON_LABEL[key] ?? key}
                    </option>
                  ))}
                </select>
                {problems[`featureCards.${i}`] && <p className="w360-error-text">{problems[`featureCards.${i}`]}</p>}
              </div>
              <div className={styles.contentTools}>
                <button type="button" className={styles.iconButton} aria-label={`Move card ${i + 1} up`} disabled={busy || i === 0} onClick={() => onChange(move(cards, i, i - 1))}>
                  ↑
                </button>
                <button type="button" className={styles.iconButton} aria-label={`Move card ${i + 1} down`} disabled={busy || i === cards.length - 1} onClick={() => onChange(move(cards, i, i + 1))}>
                  ↓
                </button>
                <button type="button" className={styles.iconButton} aria-label={`Remove card ${i + 1}`} disabled={busy} onClick={() => onChange(cards.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {problems.featureCards && <p className="w360-error-text">{problems.featureCards}</p>}
      <button
        type="button"
        className={`w360-btn w360-btn-secondary ${styles.addPlan}`}
        disabled={busy || cards.length >= LIMITS.featureCards}
        onClick={() => onChange([...cards, { key: contentKey(), title: "", description: "", icon: "" }])}
      >
        <span aria-hidden="true">+</span> Add feature card
      </button>
    </fieldset>
  );
}

export function FaqEditor({ faqs, problems, busy, onChange }: { faqs: FaqDraft[]; problems: Problems; busy: boolean; onChange: (faqs: FaqDraft[]) => void }) {
  const id = useId();
  const set = (i: number, patch: Partial<FaqDraft>) => onChange(faqs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  return (
    <fieldset className={styles.group}>
      <legend>Questions before you buy (FAQs)</legend>
      <p className="w360-hint">
        Shown at the bottom of the product page, in this order. Without any, the page answers only what follows from the product&apos;s own settings (trial, GST, seats). Up to {LIMITS.faqs}.
      </p>
      {faqs.length > 0 && (
        <ol className={styles.contentList}>
          {faqs.map((q, i) => (
            <li key={q.key} className={styles.contentItem}>
              <div className={styles.contentFields}>
                <label className="w360-label" htmlFor={`${id}-q-${i}`}>
                  Question
                </label>
                <input
                  id={`${id}-q-${i}`}
                  className="w360-input"
                  value={q.question}
                  maxLength={LIMITS.faqQuestion}
                  disabled={busy}
                  placeholder="e.g. Do I need a card for the trial?"
                  aria-invalid={problems[`faqs.${i}`] ? true : undefined}
                  onChange={(e) => set(i, { question: e.target.value })}
                />
                <label className="w360-label" htmlFor={`${id}-a-${i}`}>
                  Answer
                </label>
                <textarea
                  id={`${id}-a-${i}`}
                  className="w360-input"
                  rows={3}
                  value={q.answer}
                  maxLength={LIMITS.faqAnswer}
                  disabled={busy}
                  onChange={(e) => set(i, { answer: e.target.value })}
                />
                {problems[`faqs.${i}`] && <p className="w360-error-text">{problems[`faqs.${i}`]}</p>}
              </div>
              <div className={styles.contentTools}>
                <button type="button" className={styles.iconButton} aria-label={`Move question ${i + 1} up`} disabled={busy || i === 0} onClick={() => onChange(move(faqs, i, i - 1))}>
                  ↑
                </button>
                <button type="button" className={styles.iconButton} aria-label={`Move question ${i + 1} down`} disabled={busy || i === faqs.length - 1} onClick={() => onChange(move(faqs, i, i + 1))}>
                  ↓
                </button>
                <button type="button" className={styles.iconButton} aria-label={`Remove question ${i + 1}`} disabled={busy} onClick={() => onChange(faqs.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {problems.faqs && <p className="w360-error-text">{problems.faqs}</p>}
      <button
        type="button"
        className={`w360-btn w360-btn-secondary ${styles.addPlan}`}
        disabled={busy || faqs.length >= LIMITS.faqs}
        onClick={() => onChange([...faqs, { key: contentKey(), question: "", answer: "" }])}
      >
        <span aria-hidden="true">+</span> Add question
      </button>
    </fieldset>
  );
}
