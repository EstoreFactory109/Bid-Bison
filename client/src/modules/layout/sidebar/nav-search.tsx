import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import styled from "styled-components";
import { findNavMatches, type NavEntry } from "./lib/nav-search";

/** The search box at the top of the sidebar: finds pages, tabs and account settings, like SellerQI's. */
const Wrap = styled.div`
  position: relative;
  padding: 0 12px 12px;

  .bb-nav-search-input {
    width: 100%;
    height: 36px;
    padding: 0 12px 0 34px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-muted);
    color: var(--color-text-primary);
    font-size: 13px;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .bb-nav-search-input::placeholder {
    color: var(--color-text-muted);
  }
  .bb-nav-search-input:focus {
    border-color: var(--color-primary);
    box-shadow: 0 0 0 3px var(--color-primary-soft);
  }
  .bb-nav-search-icon {
    position: absolute;
    left: 24px;
    top: 18px;
    transform: translateY(-50%);
    font-size: 16px;
    color: var(--color-text-muted);
    cursor: pointer;
  }
  .bb-nav-search-list {
    position: absolute;
    left: 12px;
    right: 12px;
    top: 40px;
    z-index: 1050;
    max-height: 300px;
    overflow-y: auto;
    padding: 4px;
    border-radius: 12px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-raised);
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.25);
  }
  .bb-nav-search-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    text-align: left;
    cursor: pointer;
    color: var(--color-text-primary);
    font-size: 13px;
  }
  .bb-nav-search-row:hover,
  .bb-nav-search-row.is-active {
    background: var(--color-hover-bg);
  }
  .bb-nav-search-row small {
    font-size: 11px;
    color: var(--color-text-muted);
  }
  .bb-nav-search-empty {
    padding: 8px 10px;
    font-size: 13px;
    color: var(--color-text-muted);
  }
`;

const isExternal = (path: string) => /^https?:\/\//.test(path);

const NavSearch = ({ entries, onNavigate }: { entries: NavEntry[]; onNavigate?: () => void }) => {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => findNavMatches(entries, query), [entries, query]);

  useEffect(() => setActive(0), [query]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const go = (entry?: NavEntry) => {
    if (!entry) return;
    setQuery("");
    setOpen(false);
    onNavigate?.();
    if (isExternal(entry.path)) window.location.href = entry.path;
    else navigate(entry.path);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      go(matches[active] ?? matches[0]);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, Math.max(matches.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const showList = open && query.trim().length > 0;

  return (
    <Wrap ref={ref} data-testid="nav-search">
      <i className="ki-outline ki-magnifier bb-nav-search-icon" onClick={() => go(matches[0])} aria-hidden="true" />
      <input
        className="bb-nav-search-input"
        type="search"
        value={query}
        placeholder="Search pages, tabs, settings..."
        aria-label="Search pages"
        role="combobox"
        aria-expanded={showList}
        aria-controls="bb-nav-search-list"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <div className="bb-nav-search-list" id="bb-nav-search-list" role="listbox">
          {matches.length === 0 ? (
            <div className="bb-nav-search-empty">Nothing matches that. Try another word.</div>
          ) : (
            matches.map((entry, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === active}
                key={entry.path}
                className={`bb-nav-search-row${i === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(entry)}
              >
                <span>{entry.label}</span>
                {entry.section && <small>{entry.section}</small>}
              </button>
            ))
          )}
        </div>
      )}
    </Wrap>
  );
};

export default NavSearch;
