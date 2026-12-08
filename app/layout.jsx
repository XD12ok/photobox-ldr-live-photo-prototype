import "./globals.css";

export const metadata = {
  title: "Photobox",
  description: "Jepret foto dari kamera dan simpan.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
