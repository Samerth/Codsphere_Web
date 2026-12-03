"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CODCRM_FORM_ORDER_FLOW,
  CODCRM_ORIGIN,
  codcrmEmbedPath,
  type CodCrmEmbedKind,
} from "@/lib/codcrm-embeds";

interface CodCRMEmbedProps {
  minHeight?: number;
  kind?: CodCrmEmbedKind;
  slug?: string;
  /** Forced into the iframe as utm_source (and `source`) so the channel is tagged. */
  source?: string;
  title?: string;
  /** "card" is the cyan-to-navy frame used on /contact. "plain" is for tight slots like the footer. */
  variant?: "card" | "plain";
  className?: string;
  /** Always set on the iframe URL (overwrites first-touch UTMs for the same key). */
  params?: Record<string, string>;
  /** Set only when first-touch / the current URL does not already have the key. */
  defaultParams?: Record<string, string>;
  /**
   * Shown if the embed is missing (404) or never becomes ready. For forms,
   * readiness is a height postMessage. For booking pages, reveal readiness is
   * a 200 from /api/codcrm-embed-status (book-data); once ok:true, height
   * still follows codcrmFormHeight. The iframe is collapsed when this is
   * shown so a dead booking calendar does not stay 720px tall.
   */
  fallback?: ReactNode;
  fallbackTimeoutMs?: number;
}

export function CodCRMEmbed({
  minHeight = 640,
  kind = "form",
  slug = CODCRM_FORM_ORDER_FLOW,
  source,
  title,
  variant = "card",
  className,
  params,
  defaultParams,
  fallback,
  fallbackTimeoutMs,
}: CodCRMEmbedProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** Starting size only; postMessage heights may shrink below this (floor 200). */
  const [height, setHeight] = useState(minHeight);
  const heightRef = useRef(minHeight);
  const [src, setSrc] = useState(`${codcrmEmbedPath(kind, slug)}?embed=1`);
  const [showFallback, setShowFallback] = useState(false);
  const readyRef = useRef(false);
  /** Latched result of /api/codcrm-embed-status. false cannot be cleared by iframe messages. */
  const statusOkRef = useRef<boolean | null>(fallback ? null : true);
  const [statusOk, setStatusOk] = useState<boolean | null>(fallback ? null : true);
  /** A form posted its own height while status was still unknown (ok: null). */
  const [formHeightReady, setFormHeightReady] = useState(false);

  const iframeTitle =
    title ||
    (kind === "booking" ? "Book a 30-minute call" : "Book a free 30-min order-flow map");

  const timeoutMs = fallbackTimeoutMs ?? (fallback ? 8000 : undefined);

  const paramsKey = JSON.stringify(params ?? {});
  const defaultParamsKey = JSON.stringify(defaultParams ?? {});

  useEffect(() => {
    const qs = new URLSearchParams();
    const resolvedParams = JSON.parse(paramsKey) as Record<string, string>;
    const resolvedDefaults = JSON.parse(defaultParamsKey) as Record<string, string>;
    let first: Record<string, string> = {};
    try {
      first = JSON.parse(sessionStorage.getItem("codsphere_utm") || "{}");
    } catch {
      first = {};
    }
    const pageQs = new URLSearchParams(window.location.search);
    pageQs.forEach((v, k) => {
      if (k.startsWith("utm_") && !first[k]) first[k] = v;
    });
    try {
      sessionStorage.setItem("codsphere_utm", JSON.stringify(first));
    } catch {
      /* ignore quota / private mode */
    }

    Object.entries(first).forEach(([k, v]) => qs.set(k, v));
    Object.entries(resolvedDefaults).forEach(([k, v]) => {
      if (v && !qs.get(k)) qs.set(k, v);
    });
    Object.entries(resolvedParams).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    if (source) {
      qs.set("utm_source", source);
      qs.set("source", source);
    }
    qs.set("embed", "1");
    setSrc(`${codcrmEmbedPath(kind, slug)}?${qs.toString()}`);
  }, [kind, slug, source, paramsKey, defaultParamsKey]);

  useEffect(() => {
    // Prop minHeight is a starting height only — do not re-raise after a shrink.
    if (!readyRef.current) {
      heightRef.current = minHeight;
      setHeight(minHeight);
    }
  }, [minHeight]);

  useEffect(() => {
    const scrollIframeTopIntoView = () => {
      const el = iframeRef.current;
      if (!el) return;
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "start",
      });
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== CODCRM_ORIGIN) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;

      const payload = data as {
        type?: unknown;
        height?: unknown;
        codcrmFormHeight?: unknown;
        scrollTop?: unknown;
      };

      const isScrollOnly = payload.type === "codcrmScrollTop";
      const isTypedHeight = payload.type === "codcrmFormHeight";
      const rawHeight = isTypedHeight
        ? Number(payload.height)
        : Number(payload.codcrmFormHeight);
      const hasHeight = Number.isFinite(rawHeight) && rawHeight >= 200;
      const wantScrollTop = isScrollOnly || payload.scrollTop === true;

      if (!hasHeight && !isScrollOnly) return;

      // A missing-slug status wins over any later height / scroll message.
      if (statusOkRef.current === false) return;
      // Booking readiness is still the status check: ignore until ok:true.
      if (kind === "booking" && statusOkRef.current !== true) return;

      if (hasHeight) {
        const next = Math.ceil(rawHeight);
        const shrunk = next < heightRef.current;
        heightRef.current = next;
        // Apply decreases as well as increases — no Math.max / sticky floor
        // beyond the 200px message gate.
        readyRef.current = true;
        setFormHeightReady(true);
        setShowFallback(false);
        setHeight(next);
        if (shrunk || wantScrollTop) {
          requestAnimationFrame(scrollIframeTopIntoView);
        }
        return;
      }

      if (wantScrollTop) {
        requestAnimationFrame(scrollIframeTopIntoView);
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [kind]);

  useEffect(() => {
    if (!fallback) return;
    readyRef.current = false;
    statusOkRef.current = null;
    setStatusOk(null);
    setFormHeightReady(false);
    setShowFallback(false);

    const timeoutId =
      timeoutMs != null
        ? window.setTimeout(() => {
            if (!readyRef.current) setShowFallback(true);
          }, timeoutMs)
        : undefined;

    const statusUrl = `/api/codcrm-embed-status?kind=${encodeURIComponent(kind)}&slug=${encodeURIComponent(slug)}`;
    fetch(statusUrl, { cache: "no-store" })
      .then((res) => res.json())
      .then((data: { ok?: boolean | null }) => {
        if (data.ok === true) {
          statusOkRef.current = true;
          setStatusOk(true);
          readyRef.current = true;
          setShowFallback(false);
          if (timeoutId != null) window.clearTimeout(timeoutId);
        } else if (data.ok === false) {
          // Latch: iframe messages must not reopen this embed.
          statusOkRef.current = false;
          setStatusOk(false);
          readyRef.current = false;
          setShowFallback(true);
          if (timeoutId != null) window.clearTimeout(timeoutId);
        }
      })
      .catch(() => {
        /* keep the timeout as a last resort */
      });

    return () => {
      if (timeoutId != null) window.clearTimeout(timeoutId);
    };
  }, [fallback, timeoutMs, kind, slug, src]);

  // Keep the iframe mounted (so a live slug can load in the background) but
  // hide it until the status check resolves, or until a form posts its own
  // height while status is still unknown (ok: null). That avoids a flash of
  // CodCRM's "Form not found" / "This booking link isn't available" page, and
  // still shows a live form if the status API is unreachable. Booking
  // readiness is only status ok:true. A latched ok:false never reveals the
  // iframe, even if a later postMessage arrives.
  const revealIframe =
    !fallback ||
    statusOk === true ||
    (kind === "form" && formHeightReady && statusOk !== false);

  const iframe = (
    <iframe
      ref={iframeRef}
      src={src}
      title={iframeTitle}
      className="w-full scroll-mt-28 rounded-[14px] bg-white block border-0 overflow-hidden"
      style={{
        // Height follows postMessage both up and down; minHeight prop is only
        // the initial state, not a sticky CSS floor.
        height: revealIframe ? height : 0,
        visibility: revealIframe ? "visible" : "hidden",
        opacity: revealIframe ? 1 : 0,
      }}
      // Live booking pages grow via codcrmFormHeight; keep scrolling off for
      // forms so a short card never shows an inner scrollbar.
      {...(kind === "booking" ? {} : { scrolling: "no" as const })}
    />
  );

  const frame =
    variant === "plain" ? (
      <div>{iframe}</div>
    ) : (
      <div className="scroll-mt-28 rounded-[24px] p-[3px] bg-linear-to-r from-[#33FCFE] to-[#010B66] max-w-[900px] mx-auto overflow-hidden">
        <div className="rounded-[22px] bg-[#F3F3F3] p-6 md:p-8 overflow-hidden">{iframe}</div>
      </div>
    );

  if (!fallback) {
    return variant === "plain" ? (
      <div className={className}>{iframe}</div>
    ) : (
      <div
        className={`scroll-mt-28 rounded-[24px] p-[3px] bg-linear-to-r from-[#33FCFE] to-[#010B66] max-w-[900px] mx-auto overflow-hidden ${className ?? ""}`}
      >
        <div className="rounded-[22px] bg-[#F3F3F3] p-6 md:p-8 overflow-hidden">{iframe}</div>
      </div>
    );
  }

  return (
    <div className={className}>
      {statusOk === null && !revealIframe ? (
        <p className="sr-only" aria-live="polite">
          Checking whether this form is available
        </p>
      ) : null}
      {showFallback ? fallback : null}
      <div
        aria-hidden={!revealIframe}
        style={
          revealIframe
            ? undefined
            : {
                position: "absolute",
                width: 0,
                height: 0,
                overflow: "hidden",
                visibility: "hidden",
                opacity: 0,
                pointerEvents: "none",
              }
        }
      >
        {frame}
      </div>
    </div>
  );
}
