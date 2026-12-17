import type { ReactNode } from "react";

/** A section that exists in the app's shape but isn't built yet. */
export function Soon({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="soon">
      <section className="glass panel soon-card rise">
        <span className="soon-icon">{icon}</span>
        <h1 className="soon-title">{title}</h1>
        <p className="hero-sub">{children}</p>
      </section>
    </div>
  );
}
