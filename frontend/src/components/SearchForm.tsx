/**
 * Search form component for entering city, check-in date, check-out date,
 * and optional mock simulation overrides for live demos.
 */

import React, { useState } from 'react';
import type { MockSimulationMode, SearchFormValues } from '../types';

interface SearchFormProps {
  /** Whether a hotel rate search request is currently running. */
  isLoading: boolean;
  /** Called with validated search values when the user submits the form. */
  onSubmit: (values: SearchFormValues) => void;
  /** Called when the user clicks Cancel to abort the active request. */
  onCancel: () => void;
}

const SIMULATION_OPTIONS: Array<{ value: MockSimulationMode; label: string }> = [
  { value: 'normal', label: 'Normal (deterministic rates)' },
  { value: 'slow', label: 'Slow (>5s delay - triggers timeout)' },
  { value: 'flaky', label: 'Flaky (fails 2x then succeeds)' },
  { value: 'error', label: 'Server Error (HTTP 500)' },
  { value: 'empty', label: 'Empty Response ([])' },
  { value: 'bad-request', label: 'Client Error (HTTP 400, no retry)' },
  { value: 'malformed', label: 'Malformed JSON' },
  { value: 'invalid-prices', label: 'Mixed Valid + Invalid Prices' },
];

/**
 * Formats a Date object as YYYY-MM-DD in local time for HTML date inputs.
 */
function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns default check-in (tomorrow) and check-out (3 days from now) dates.
 */
function getDefaultDates(): { checkIn: string; checkOut: string } {
  const checkInDate = new Date();
  checkInDate.setDate(checkInDate.getDate() + 1);

  const checkOutDate = new Date();
  checkOutDate.setDate(checkOutDate.getDate() + 3);

  return {
    checkIn: toDateInputValue(checkInDate),
    checkOut: toDateInputValue(checkOutDate),
  };
}

/**
 * Validates form inputs before calling the backend API.
 * Mirrors backend validation so users get instant feedback.
 */
function validateForm(city: string, checkIn: string, checkOut: string): string | null {
  if (city.trim().length === 0) {
    return 'Please enter a city name.';
  }
  if (!checkIn) {
    return 'Please select a check-in date.';
  }
  if (!checkOut) {
    return 'Please select a check-out date.';
  }
  if (checkOut <= checkIn) {
    return 'Check-out date must be after the check-in date.';
  }
  return null;
}

export function SearchForm({ isLoading, onSubmit, onCancel }: SearchFormProps) {
  const defaults = getDefaultDates();
  const [city, setCity] = useState('Delhi');
  const [checkIn, setCheckIn] = useState(defaults.checkIn);
  const [checkOut, setCheckOut] = useState(defaults.checkOut);
  const [supplierAMode, setSupplierAMode] = useState<MockSimulationMode>('normal');
  const [supplierBMode, setSupplierBMode] = useState<MockSimulationMode>('normal');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const error = validateForm(city, checkIn, checkOut);
    if (error) {
      setValidationError(error);
      return;
    }

    setValidationError(null);
    onSubmit({
      city: city.trim(),
      checkIn,
      checkOut,
      supplierAMode,
      supplierBMode,
    });
  };

  return (
    <form className="card form" onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label htmlFor="city">City</label>
        <input
          id="city"
          type="text"
          placeholder="e.g., Delhi, Mumbai, Goa"
          value={city}
          onChange={(event) => setCity(event.target.value)}
          disabled={isLoading}
          required
        />
        <span className="hint">
          Demo prices: Delhi (A cheaper), Mumbai (B cheaper), Goa (exact tie &rarr; A wins).
        </span>
      </div>

      <div className="date-row">
        <div className="field">
          <label htmlFor="checkIn">Check-in Date</label>
          <input
            id="checkIn"
            type="date"
            value={checkIn}
            onChange={(event) => setCheckIn(event.target.value)}
            disabled={isLoading}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="checkOut">Check-out Date</label>
          <input
            id="checkOut"
            type="date"
            value={checkOut}
            onChange={(event) => setCheckOut(event.target.value)}
            disabled={isLoading}
            required
          />
        </div>
      </div>

      <details className="simulation-panel">
        <summary>Demo Simulation Options (Optional)</summary>
        <div className="date-row simulation-grid">
          <div className="field">
            <label htmlFor="supplierAMode">Supplier A Behavior</label>
            <select
              id="supplierAMode"
              value={supplierAMode}
              onChange={(event) => setSupplierAMode(event.target.value as MockSimulationMode)}
              disabled={isLoading}
            >
              {SIMULATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="supplierBMode">Supplier B Behavior</label>
            <select
              id="supplierBMode"
              value={supplierBMode}
              onChange={(event) => setSupplierBMode(event.target.value as MockSimulationMode)}
              disabled={isLoading}
            >
              {SIMULATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </details>

      {validationError && (
        <div className="banner banner-error" role="alert">
          {validationError}
        </div>
      )}

      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={isLoading}>
          {isLoading ? 'Searching...' : 'Search Hotels'}
        </button>

        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCancel}
          disabled={!isLoading}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
