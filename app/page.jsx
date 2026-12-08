import Link from "next/link";

export default function Landing() {
  return (
    <main className="landing">
      <header className="landing-header">
        <span className="brand">Photobox</span>
        <span className="tagline">strip foto dari kamera, langsung jadi.</span>
      </header>

      <div className="landing-main">
        <div className="landing-copy">
          <p className="eyebrow">PHOTOBOOTH MINI</p>
          <h1>Tiga jepretan, satu strip yang bisa hidup.</h1>
          <p className="landing-desc">
            Jepret tiga foto berurutan, tahan untuk memutarnya seperti Live Photo, lalu unduh
            sebagai PNG, GIF, atau video yang berulang.
          </p>
          <Link href="/photobox" className="cta">
            Buka Photobox <span aria-hidden="true">→</span>
          </Link>
          <ul className="features">
            <li>3 foto jadi 1 strip</li>
            <li>Live Photo saat ditekan</li>
            <li>Auto-play &amp; unduh video</li>
          </ul>
        </div>

        <div className="landing-preview" aria-hidden="true">
          <div className="frame">
            <div className="frame-inner">
              <div className="slot" />
              <div className="slot" />
              <div className="slot" />
            </div>
          </div>
          <span className="preview-caption">pratinjau strip</span>
        </div>
      </div>
    </main>
  );
}
