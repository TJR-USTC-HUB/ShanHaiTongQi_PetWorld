# 这台电脑有、其他电脑不一定有的资源

本次是**暂停中的未完成快照**。以下说明仅整理现有资源与接入方法，没有继续开发、部署或迁移私人凭据。

## 1. 什么已经推送，什么没有

| 资源 | Git里有吗 | 换电脑后怎样处理 |
|---|---|---|
| 本项目手机端、后台、API、数据库结构/迁移、测试 | 有 | 拉取指定特性分支，按[接手开发](接手开发.md)配置 |
| 本轮原确认方案、4张历史参考图、精选实际验收截图/结果 | 有，`docs/handoff/` | 可直接阅读；不是线上已更新证明 |
| 手写字体与许可证、背景等项目静态资源 | 有，`public/` | 跟随代码安装，不需从旧电脑再找字体 |
| AIKeyHub调用适配器与模型选择配置 | 有，`src/server/ai/aikeyhub.ts`、`llm.ts`、`vision.ts`、`config/llm.json` | 继续复用，不重写直连DeepSeek Key |
| AIKeyHub网关服务本身及其持久化数据 | **不在本项目Git里** | 原电脑另有独立项目；新电脑需能访问同一授权网关，或由资源负责人安排正式迁移 |
| 本项目AIKeyHub设备身份 | **没有** | 为新电脑签发/安全配置项目设备身份；不要复制别人的私钥进Git |
| 开发库、测试库、线上库的数据 | **没有** | 新电脑建立独立库；需要既有订单时，由资源负责人安全提供数据库备份 |
| 已上传照片、视频、PDF、原声等私有文件 | **没有** | 随需要恢复的数据库一并安全迁移原文件目录，保留对象键/哈希；只有数据库会出现图片找不到 |
| `.env`、数据库密码、手机号加密密钥、后台密码、登录Cookie | **没有** | 各电脑私下配置；既有加密数据必须使用相配套的加密密钥 |
| 地图服务凭据 | **没有** | 地址API读取 `AMAP_WEB_SERVICE_KEY` 或 `TENCENT_MAP_KEY`；无凭据时存在Nominatim适配，但网络/覆盖范围不保证等同国内地图 |
| 知乎OAuth凭据、Access Secret、登记回调 | **没有** | 在授权平台配置，`APP_URL`与登记的HTTPS回调对应；不是手机端写死App Key |
| 图片/动态生成的媒体供应商额度 | **没有** | 可选媒体接口与文字/视觉核验是不同能力；现有 `CREDIT_MEDIA_API_KEY`/媒体配置需按实际服务提供。不能因为DeepSeek文字/视觉可用就声称已经能生成视频 |
| ffmpeg | 不随Git安装 | 音视频处理需要时安装，并通过 `FFMPEG_PATH`或PATH提供 |
| MultiAI-Hub协作工具 | **不在本项目Git里** | 独立私有仓库 `https://github.com/FOWEPJF255/MultiAI-Hub`；仅在有授权访问与模型额度时使用 |
| cpolar隧道、云服务器SSH/控制台、域名DNS与TLS配置 | **没有** | 由资源负责人安全配置。旧公网隧道可能失效，不把旧链接当作部署入口的唯一依据 |
| 旧电脑的临时启动脚本、隔离库、浏览器登录态 | **没有，也不应依赖** | 使用仓库里的标准脚本从新环境启动 |

## 2. 本项目AI接口到底怎样调用

实际链路：

```text
手机端/后台
  → 本项目服务端领域API
  → llm.ts / vision.ts
  → aikeyhub.ts（读取服务端私有设备身份、逐请求签名）
  → AIKeyHub /v1/chat/completions
  → 项目获分配的 DeepSeek 模型与额度
```

模型选择：`deepseek-flash`。已通过统一网关在原电脑验证真实图片输入；这不等于新电脑拥有现成身份或网络已通。

服务端配置如下，私有路径在新电脑自行配置：

```dotenv
AI_MODE=real
LLM_PROVIDER=aikeyhub
VISION_PROVIDER=aikeyhub
VISION_MODEL=deepseek-flash
VISION_VERIFY=on
AIKEYHUB_DEVICE_FILE=新电脑服务端的私有device.json路径
```

设备文件格式由现有适配器验证：`version=1`、`hub_url`、`project_id`、`device_id`、`private_key`。本项目的 `project_id` 是 `shanhai-tongqi`；私钥必须由授权签发流程提供，本文不含真实值。

适配器已经实现：

- 对实际UTF-8请求正文算SHA-256，使用Ed25519生成EdDSA JWT。
- JWT绑定设备、项目、网关准确origin、HTTP方法、`/v1/chat/completions`路径、正文哈希、请求编号和随机nonce，有效期30秒。新电脑需校准时间。
- 请求带 `Authorization: Bearer <逐次签名>` 和 `Idempotency-Key`，不是长期通用Bearer Token，也不是把上游Key交给前端。
- `AIKEYHUB_LOCAL_URL`仅用于确实同机的回环转发，并保留设备身份中的Host/aud约束。

继续使用现有代码即可；不要让新AI按本文重新手写一套鉴权或把设备私钥放进浏览器。

## 3. 原电脑的AIKeyHub在哪里，新电脑怎样接

资源定位（仅定位，不代表这些目录会出现在其他电脑）：

- 网关独立项目：`C:\1AAAProject\Agent-Project\AIKeyHub`
- 权威说明：该项目的 `README.md`
- 原电脑设备文件惯例：`%LOCALAPPDATA%\AIKeyHubClients\shanhai-tongqi\device.json`
- 本轮网关本机入口：`http://127.0.0.1:9410`

**重要区别：** `127.0.0.1`永远是当前电脑。另一台电脑填相同地址，会找它自己的网关，不会自动连接原电脑。当前没有在本次交接中建立或验证可供其他电脑访问的公网网关地址。

优先由网关资源负责人安排一个获授权、可达的HTTPS入口及新设备；不要直接把9410裸露公网、复制SQLite文件启动多份独立网关，或重用别的项目设备。

AIKeyHub当前README提供的签发命令形式如下。**只能在网关负责人控制的环境、使用该网关实际数据目录操作**；需要先确认 `shanhai-tongqi` 项目及模型/额度分配已经存在。本次没有执行签发：

```powershell
.\.venv\Scripts\python.exe -m aikeyhub enroll --project shanhai-tongqi --name "ShanHaiTongQi new backend" --output C:\PrivateAIIdentities\shanhai-tongqi\device.json
```

若负责人更换网关origin，需要为该准确origin签发相匹配身份；不能只在JSON里改URL。设备文件安全转交给真正调用网关的项目后端运行账户，限制文件权限。上游DeepSeek Key、网关 `master.key` 和整个网关数据库都不应交给普通前端或收入本项目Git。

## 4. 其他电脑还没拿到这些资源时

可以先安装项目、创建新本地数据库，用明确的 `AI_MODE=fake` 启动双端并继续非模型功能。真实网关、历史图片、OAuth、音视频处理等按上表标为“待配置/待验”，不能静默伪装成功，也不需要为了跑页面索要上游Key。

需要延续原来某一笔订单时，必须有对应数据库记录与私有文件；代码和截图不能还原原订单。可另建明确标记的演示数据，但不能称为原订单或真实成交。

本资源说明与本仓库适配器、原电脑AIKeyHub README核对编写；未复制真实密钥、私钥、Cookie、数据库或上传材料。
