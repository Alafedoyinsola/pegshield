import { contractUrl, txUrl } from "../config.js";
import { short } from "../format.js";

const PHASE_TEXT = {
  Normal: "Normal",
  Watch: "Watching a possible depeg",
  Triggered: "Depeg confirmed: paying claims",
};

export function PhaseBadge({ phase }) {
  return <span className={`badge phase-${phase.toLowerCase()}`}>{PHASE_TEXT[phase] ?? phase}</span>;
}

export function Badge({ tone = "neutral", children, title }) {
  return (
    <span className={`badge tone-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

export const TxLink = ({ hash, children }) =>
  hash ? (
    <a href={txUrl(hash)} target="_blank" rel="noreferrer">
      {children ?? short(hash)}
    </a>
  ) : null;

export const ContractLink = ({ id, children }) => (
  <a href={contractUrl(id)} target="_blank" rel="noreferrer" title={id}>
    {children ?? short(id)}
  </a>
);

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Notice({ tone = "info", children }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

export function Loading({ what = "Reading from Stellar testnet…" }) {
  return <div className="loading">{what}</div>;
}
