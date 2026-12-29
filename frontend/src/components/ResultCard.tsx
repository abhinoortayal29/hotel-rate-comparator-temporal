/**
 * Displays the cheapest hotel result card, "No hotels found" state,
 * or error banner along with a compact per-supplier status summary.
 */

import type { SearchResponse, SupplierResult } from '../types';

interface ResultCardProps {
  /** Completed API response, or null if no search has completed yet. */
  response: SearchResponse | null;
  /** Network or request-level error message (e.g., backend unreachable). */
  errorMessage: string | null;
  /** True when the user clicked Cancel mid-flight. */
  wasCancelled: boolean;
}

/**
 * Formats an INR price with Indian digit grouping (e.g., 4200 -> "₹4,200").
 */
function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * Renders a small status list so developers can see how each supplier behaved
 * (success, empty, timeout, or error) during fallback and retry scenarios.
 */
function SupplierBreakdown({ suppliers }: { suppliers: SupplierResult[] }) {
  if (suppliers.length === 0) {
    return null;
  }

  return (
    <div className="supplier-breakdown">
      <h3>Supplier Responses</h3>
      <ul>
        {suppliers.map((supplier) => (
          <li key={supplier.supplierId} className="supplier-row">
            <span className="supplier-name">{supplier.supplierName}</span>
            {supplier.status === 'success' && (
              <span className="badge badge-success">
                {supplier.hotels.length} hotel{supplier.hotels.length === 1 ? '' : 's'}
              </span>
            )}
            {supplier.status === 'empty' && (
              <span className="badge badge-muted">Empty ([])</span>
            )}
            {supplier.status === 'error' && (
              <span className="badge badge-error" title={supplier.error}>
                {supplier.error || 'Failed'}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ResultCard({ response, errorMessage, wasCancelled }: ResultCardProps) {
  if (wasCancelled) {
    return (
      <section className="card banner banner-info" aria-live="polite">
        <strong>Search cancelled.</strong> The request was aborted and the Temporal workflow was
        signalled to stop.
      </section>
    );
  }

  if (errorMessage) {
    return (
      <section className="card banner banner-error" role="alert">
        <strong>Search failed:</strong> {errorMessage}
        {response && <SupplierBreakdown suppliers={response.suppliers} />}
      </section>
    );
  }

  if (!response) {
    return null;
  }

  if (response.status === 'no_hotels') {
    return (
      <section className="card" aria-live="polite">
        <h2>No hotels found</h2>
        <p className="muted">
          No valid hotel rates were returned for your search dates. Try another city or date range.
        </p>
        <SupplierBreakdown suppliers={response.suppliers} />
      </section>
    );
  }

  if (response.status === 'error') {
    return (
      <section className="card banner banner-error" role="alert">
        <strong>Search failed:</strong> {response.error}
        <SupplierBreakdown suppliers={response.suppliers} />
      </section>
    );
  }

  const { bestOffer } = response;

  return (
    <section className="card result-card" aria-live="polite">
      <div className="result-header">
        <span className="label-pill">Best Rate Found</span>
      </div>

      <h2 className="hotel-name">{bestOffer.name}</h2>

      <div className="result-metrics">
        <div>
          <span className="metric-label">Price (INR)</span>
          <span className="metric-value price">{formatInr(bestOffer.price)}</span>
        </div>
        <div>
          <span className="metric-label">Supplier</span>
          <span className="metric-value">{bestOffer.supplierName}</span>
        </div>
      </div>

      <SupplierBreakdown suppliers={response.suppliers} />
    </section>
  );
}
