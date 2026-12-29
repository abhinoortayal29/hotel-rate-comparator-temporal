/**
 * Root React component for the Hotel Rate Comparator.
 *
 * Manages request lifecycle using `AbortController` so clicking Cancel immediately
 * aborts the HTTP request and triggers workflow cancellation on the Express backend.
 */

import { useEffect, useRef, useState } from 'react';
import { ResultCard } from './components/ResultCard';
import { SearchForm } from './components/SearchForm';
import type { SearchFormValues, SearchResponse } from './types';

export function App() {
  const [isLoading, setIsLoading] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [wasCancelled, setWasCancelled] = useState(false);

  // Stores the AbortController for the active search request so Cancel can abort it.
  const abortControllerRef = useRef<AbortController | null>(null);

  // Cancel any in-flight request if the user navigates away or closes the component.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  /**
   * Builds optional supplierOverrides when the user selects non-default demo modes.
   */
  function buildOverrides(values: SearchFormValues) {
    const overrides: Record<string, { mode: string }> = {};

    if (values.supplierAMode !== 'normal') {
      overrides.supplierA = { mode: values.supplierAMode };
    }
    if (values.supplierBMode !== 'normal') {
      overrides.supplierB = { mode: values.supplierBMode };
    }

    return Object.keys(overrides).length > 0 ? overrides : undefined;
  }

  const handleSearch = async (values: SearchFormValues) => {
    // Cancel any previous request defensively before starting a new one.
    abortControllerRef.current?.abort();

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setResponse(null);
    setErrorMessage(null);
    setWasCancelled(false);

    try {
      const supplierOverrides = buildOverrides(values);
      const res = await fetch('/api/search-hotels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          city: values.city,
          checkIn: values.checkIn,
          checkOut: values.checkOut,
          ...(supplierOverrides ? { supplierOverrides } : {}),
        }),
      });

      const payload = (await res.json()) as SearchResponse;

      if (!res.ok) {
        setResponse(payload);
        setErrorMessage(
          payload.status === 'error'
            ? payload.error
            : `Request failed with HTTP ${res.status}.`
        );
        return;
      }

      setResponse(payload);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setWasCancelled(true);
        return;
      }

      const message =
        error instanceof Error
          ? error.message
          : 'Could not reach the backend API. Make sure the server is running.';
      setErrorMessage(message);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsLoading(false);
      }
    }
  };

  const handleCancel = () => {
    abortControllerRef.current?.abort();
  };

  return (
    <main className="page">
      <header className="header">
        <h1>Hotel Rate Comparator</h1>
        <p>Compares live rates across suppliers in parallel using Temporal Workflows.</p>
      </header>

      <SearchForm isLoading={isLoading} onSubmit={handleSearch} onCancel={handleCancel} />

      {isLoading && (
        <section className="card loading-card" aria-live="polite">
          <div className="spinner" aria-hidden="true" />
          <div>
            <strong>Querying suppliers in parallel...</strong>
            <p className="muted">
              Slow suppliers time out at 5s. Transient errors retry up to 3 attempts.
            </p>
          </div>
        </section>
      )}

      {!isLoading && (
        <ResultCard
          response={response}
          errorMessage={errorMessage}
          wasCancelled={wasCancelled}
        />
      )}
    </main>
  );
}
