import "./globals.css";
import ToasterProvider from "@/components/common/ToasterProvider";
import { APP_NAME, APP_DESCRIPTION } from "@/constants/app";

export const metadata = {
  title: { default: APP_NAME, template: `%s | ${APP_NAME}` },
  description: APP_DESCRIPTION,
  icons: { icon: "/icons/favicon.svg" },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#16a34a",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <ToasterProvider />
      </body>
    </html>
  );
}
