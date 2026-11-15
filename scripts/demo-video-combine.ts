import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

/**
 * 把主人端和宠托师端的录像整理并拼成完整流程（需要 ffmpeg）：
 *   pnpm exec tsx scripts/demo-video-combine.ts [--out=experiments/p8-demo]
 * 输入（由 demo-video-p8.ts 和 demo-video-sitter.ts 先后生成）：
 *   p8-raw.webm / p8-sitter-raw.webm          完整录像（含等 AI 的全部时间）
 *   p8-demo-20s.mp4 / p8-sitter-20s.mp4        各自剪出的 ~20 秒重点
 * 输出：
 *   p8-owner-full.mp4、p8-sitter-full.mp4       完整录像转 mp4（540 宽）
 *   p8-flow-40s.mp4                             主人端重点 + 宠托师端重点（完整流程精简版）
 *   p8-flow-full.mp4                            主人端完整 + 宠托师端完整
 */
const OUT = path.resolve(process.argv.find((item) => item.startsWith("--out="))?.slice(6) ?? "experiments/p8-demo");
const file = (name: string) => path.join(OUT, name);
const run = (args: string[]) => { const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" }); if (result.status !== 0) throw new Error(`ffmpeg 失败：${args.join(" ")}`); };
const need = (name: string) => { if (!existsSync(file(name))) throw new Error(`缺少 ${name}（先运行对应的录制脚本）`); };
const encode = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-r", "30"];

for (const name of ["p8-raw.webm", "p8-sitter-raw.webm", "p8-demo-20s.mp4", "p8-sitter-20s.mp4"]) need(name);
// 完整录像转 mp4
run(["-i", file("p8-raw.webm"), "-vf", "scale=540:-2:flags=lanczos", ...encode, "-crf", "27", file("p8-owner-full.mp4")]);
run(["-i", file("p8-sitter-raw.webm"), "-vf", "scale=540:-2:flags=lanczos", ...encode, "-crf", "27", file("p8-sitter-full.mp4")]);
// 拼接（两段同尺寸，用 concat 滤镜重新编码）
const concat = (a: string, b: string, out: string, crf: string) => run(["-i", file(a), "-i", file(b), "-filter_complex", "[0:v]scale=540:1168,setsar=1,fps=30[a];[1:v]scale=540:1168,setsar=1,fps=30[b];[a][b]concat=n=2:v=1:a=0[out]", "-map", "[out]", ...encode, "-crf", crf, file(out)]);
concat("p8-demo-20s.mp4", "p8-sitter-20s.mp4", "p8-flow-40s.mp4", "22");
concat("p8-owner-full.mp4", "p8-sitter-full.mp4", "p8-flow-full.mp4", "27");
console.log("已生成：p8-owner-full.mp4、p8-sitter-full.mp4、p8-flow-40s.mp4、p8-flow-full.mp4");
