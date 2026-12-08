import { useEffect, useState } from "react";

/**
 * L'appareil sur lequel tourne l'interface. L'app iOS (apps/mobile) pose `data-platform="ios"` et `data-device`
 * (« iPhone » ou « iPad ») sur <html> avant le montage de React. Le site (apps/web) pose `data-platform="web"`.
 * Sur Mac, rien n'est posé.
 */
const root = document.documentElement;

export const isIOS = root.dataset.platform === "ios";
export const isWeb = root.dataset.platform === "web";

export type Device = "Mac" | "iPhone" | "iPad" | "Web";

export const device: Device = isWeb ? "Web" : !isIOS ? "Mac" : root.dataset.device === "iPad" ? "iPad" : "iPhone";

/** « ce Mac », « cet iPhone », « cet iPad », « ce navigateur ». */
export const thisDevice = device === "Mac" ? "ce Mac" : device === "Web" ? "ce navigateur" : `cet ${device}`;

/** « ton Mac », « ton iPhone », « ton iPad », « ton navigateur ». */
export const yourDevice = device === "Web" ? "ton navigateur" : `ton ${device}`;

/** « macOS », « iOS » (iPadOS compris) ou « le navigateur ». */
export const systemName = isIOS ? "iOS" : isWeb ? "le navigateur" : "macOS";

/** Largeur de téléphone : un seul panneau à la fois (la liste, ou la conversation, ou les réglages). */
const narrow = window.matchMedia("(max-width: 767px)");

export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(() => (isIOS || isWeb) && narrow.matches);
  useEffect(() => {
    if (!isIOS && !isWeb) return;
    const onChange = () => setPhone(narrow.matches);
    narrow.addEventListener("change", onChange);
    return () => narrow.removeEventListener("change", onChange);
  }, []);
  return phone;
}
