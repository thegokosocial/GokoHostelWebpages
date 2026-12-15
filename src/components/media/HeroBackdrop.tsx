"use client";

import Image from "next/image";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { HeroLoopVideo } from "@/lib/site";
import { heroVideoElementKey, type HeroPageKey } from "@/lib/heroVideos";
import { fetchPublicHeroVideos, peekHeroForPage } from "@/lib/fetchHeroVideos";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotion(change: () => void) {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

type HeroBackdropProps = {
  /** Shown when video is off (`prefers-reduced-motion`) or as Next/Image optimization target for static export. Omit for solid gradient fallback. */
  image?: string;
  imageAlt?: string;
  /** Seed / fallback until CMS hydrate (or final if no pageKey). */
  video?: HeroLoopVideo | null;
  /** When set, hydrates live assignment from `/api/site?page=heroes` (keeps pages static). */
  pageKey?: HeroPageKey;
  priority?: boolean;
};

export function HeroBackdrop({
  image,
  imageAlt,
  video: seedVideo,
  pageKey,
  priority = true,
}: HeroBackdropProps) {
  const reduceMotion = useSyncExternalStore(subscribeMotion,
    () => window.matchMedia(reducedMotionQuery).matches, () => false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [assignment, setAssignment] = useState<{ key: HeroPageKey; clip: HeroLoopVideo | null } | null>(null);

  useEffect(() => {
    const mq = window.matchMedia(
      "(max-width: 768px) and (orientation: portrait)",
    );
    setIsMobile(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    if (!pageKey) return;
    let active = true;
    fetchPublicHeroVideos().then((data) => {
      if (!active) return;
      setAssignment({ key: pageKey, clip: peekHeroForPage(data, pageKey) });
    });
    return () => {
      active = false;
    };
  }, [pageKey]);

  // Render the poster immediately. Exposing seed sources to the HTML parser
  // starts an autoplay download before the CMS or viewport can select a clip.
  const ready = !pageKey || assignment?.key === pageKey;
  const video = (pageKey && ready ? assignment?.clip : null) ?? seedVideo ?? null;
  const showVideo = Boolean(video) && !reduceMotion;

  useEffect(() => {
    if (!ready || !showVideo || !videoRef.current) return;
    const v = videoRef.current;
    v.muted = true;
    const play = () => {
      v.play().catch(() => {});
    };
    if (v.readyState >= 2) play();
    else v.addEventListener("canplay", play, { once: true });
    return () => v.removeEventListener("canplay", play);
  }, [ready, showVideo, video, isMobile]);

  const desktopWebm = video?.webm?.trim();
  const mobileWebm = video?.mobileWebm?.trim();
  const webmSrc = ready ? (isMobile ? mobileWebm : desktopWebm) : undefined;
  const mp4Src = ready ? (isMobile ? video?.mobileMp4 : video?.mp4) : undefined;
  const posterSrc = isMobile
    ? (video?.mobilePoster || video?.poster)
    : video?.poster;

  return (
    <div className="relative h-full min-h-full w-full">
      {!showVideo && image ? (
        <Image
          src={image}
          alt={imageAlt ?? ""}
          fill
          className="object-cover"
          sizes="100vw"
          priority={priority}
        />
      ) : !showVideo ? (
        <div
          className="absolute inset-0 bg-gradient-to-br from-brand-green-dark via-brand-green to-brand-green-dark"
          aria-hidden
        />
      ) : (
        <video
          key={heroVideoElementKey(isMobile, mp4Src, webmSrc)}
          ref={videoRef}
          className="absolute inset-0 z-0 h-full w-full object-cover"
          poster={posterSrc}
          muted
          playsInline
          loop
          autoPlay
          preload="metadata"
          aria-hidden
        >
          {webmSrc ? <source src={webmSrc} type="video/webm" /> : null}
          {mp4Src ? <source src={mp4Src} type="video/mp4" /> : null}
        </video>
      )}
    </div>
  );
}
