import { networkInterfaces } from "node:os";

/** 本机局域网 IPv4（优先 Wi-Fi/以太网网卡的私有网段，排除虚拟网卡）。 */
export function lanAddress(): { name: string; address: string } | undefined {
  const candidates = Object.entries(networkInterfaces()).flatMap(([name, items]) => (items ?? [])
    .filter((item) => item.family === "IPv4" && !item.internal).map((item) => ({ name, address: item.address })));
  return candidates.find((item) => /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(item.address) && /^(?:en|wlan|eth)/.test(item.name))
    ?? candidates.find((item) => /^(?:192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(item.address));
}
