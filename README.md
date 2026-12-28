# Rescue Agent

当 Windows 无法启动时，可以从 U 盘启动 WinPE，让同一局域网里的另一台电脑负责调用模型。工作机自动请求检查，PE 端读取故障机的分区、离线 Windows 文件和引导配置，再把结果发回工作机。

> **1.1**　已验证单机演练和跨语言通信。请只在有授权、有完整备份且可恢复的测试设备上使用。

[下载 1.1 工作机和配套 U 盘端](https://github.com/loploopwang-thu/RescueAgent/releases/tag/v1.1.0-preview.1)　已有 1.0 版 U 盘端的用户只需更新工作机。

## 两个组件

| 组件 | 入口 | 运行环境 |
| --- | --- | --- |
| [工作机 A](说明-工作机.txt) | `Start.cmd` | Windows、浏览器、Node.js 22 或 24 |
| [U 盘端 B](说明-U盘端.txt) | `RescuePE.exe` | 已有的 WinPE x64 启动盘和可用的网络驱动 |
| 单机演练 | U 盘端文件夹中的 `Demo.cmd` | 与工作机共用 Node.js，磁盘数据为模拟数据 |

## 只测试模型连接

完整解压工作机文件夹，双击 `Start.cmd`，保留控制台窗口。直接打开 `app/ui.html` 只能查看启动说明。进入「模型配置」即可测试，无需连接 WinPE 或演练端。

填写接口协议、API 地址、模型 ID 和密钥，核对实际请求地址，点击「测试连接」，再选择「保存配置」。测试会发送一条简短消息，可能产生费用。勾选记住配置时，仅将协议、地址、模型 ID 和是否需要密钥的标记写入 `%LOCALAPPDATA%\RescueAgent\model.json`。密钥仅在本次服务运行期间保留。

## 先用一台电脑试用

使用预编译的两个压缩包时，请分别完整解压。使用源码时，先按下文构建，打开 `dist` 下的两个文件夹。

1. 双击工作机的 `Start.cmd`，在网页选 `127.0.0.1` 并点击「开启配对」。
2. 双击 U 盘端的 `Demo.cmd`，按回车。把网页上的 A 码输入演练窗口，再把窗口中的 B 码输入网页。
3. 点击「本地只读排查」即可查看虚拟故障。要体验 AI 分析，先在「模型配置」中测试并保存，回到诊断工作台点击「让 AI 排查」。
4. 看到 BCD 缺失后，点击「向 PE 申请修复」，在演练窗口输入 `YES`，再检查一次结果。

本地排查不需要模型账号。AI 模式支持 Chat Completions、Responses 和 Anthropic Messages。即使使用模拟数据，模型请求也会发送到你配置的服务，可能产生费用。

## 在两台电脑上使用

将 U 盘端文件夹复制到已有 PE 启动盘的可写数据分区。工作机选择可信局域网中的 IPv4 地址并开启配对。故障机从该 U 盘启动后，运行 `RescuePE.exe`，输入工作机地址并双向确认配对码。

当前修复范围限于已核实的单系统 UEFI/GPT 设备，要求同盘 EFI 分区可读、启动管理器存在且 BCD 文件确定缺失。程序不会覆盖已有 BCD。写入前需要工作机提交申请、PE 操作员现场确认，并完成 EFI 备份校验。详情见 [U 盘端说明](说明-U盘端.txt)。

## 构建

在 Windows x64 下使用当前受支持的 Go 和 Node.js 22 或 24，交付构建使用 Go 1.27.5 和 Node.js 24。运行 `.\build.ps1` 会在 dist 下生成两个发布文件夹。运行端无 npm 依赖。工具未附带 WinPE、引导镜像、模型、密钥或管理员权限。Go 编译产物按附带的 Go 许可证分发。

- `node/work.cjs` 和 `node/ui.html` 提供本机管理页面，监听 127.0.0.1 临时端口，使用随机 URL 片段鉴权和来源检查。
- `node/model.cjs` 只从工作机调用指定模型。接口不接受带凭据的 URL，不跟随重定向。模型仅能决定下一项只读检查和生成说明，审批操作由程序控制。
- `node/demo.cjs` 只连接本机，内存模拟故障。`cmd/pe` 是真实 PE 实现，使用 Windows API 枚举卷并限定可修复条件。普通 Windows 不允许真实修复。
- `node/link.cjs` 和 `internal/link` 实现同一协议。在已选的私有 IPv4 上一次性监听 TCP 43217。临时 TLS 1.3 证书没有公共 CA 身份。身份核验依赖两边现场核对通过 TLS exporter 派生的不同配对码。链路使用 4 字节大端长度和上限 64 KiB 的 JSON 帧。仅提供固定操作，无通用终端。不要在不可信网络上使用。
- 真实修复需要通过 PE 的多项检查、单次凭据、工作机申请及 PE 本地输入的随机确认短语。EFI 备份经校验后才可启动固定的 BCDBoot 操作，随后尝试 BCDEdit 复核。若修复工具已启动，断线可能伴随部分写入。没有自动回滚。

## 验证

`node test/api.cjs` 验证地址、字段、重定向。`go vet ./cmd/pe ./internal/link` 进行静态检查。在允许运行自行构建程序的 Windows 测试机上可使用 `go test ./cmd/pe`。这些测试不执行实盘引导修复。

跨运行时的内存测试仅连接通信模块和测试数据，不包含 PE 或系统操作。可在新 PowerShell 窗口执行以下命令。

```powershell
$env:GOOS='js'
$env:GOARCH='wasm'
go build -o interop.wasm ./test/interop
node test/interop/test.cjs (go env GOROOT) interop.wasm
```

可选的 `node test/end-to-end.cjs` 使用 Playwright 与 Edge 测试两个启动器。`node test/ui.cjs` 单独检查 HTML 启动指引、未配对时测试模型、保存配置、密钥生命周期和移动端布局。需预先安装测试依赖 playwright 并使用构建生成的 dist。测试使用隔离的临时配置目录和回环地址上的模拟模型服务。

已跑通单机演练、模拟接口与跨语言内存通信。开发机应用控制阻止未签名的 Go 原生测试程序运行，尚未完成 Windows 原生测试、实体双机 WinPE 及真实磁盘验证。首次实盘试验应使用可还原环境，先保留完整镜像和恢复密钥。
