# Rescue Agent

Rescue Agent 是一款通过 SSH 远程排查和辅助修复 Windows 启动故障的工具。故障机从 U 盘进入 WinPE，由另一台电脑上的 Agent 发起检查、接收结果并分析原因。故障机无需安装大模型或额外的 SSH 服务。

工作机可自行配置模型服务。基本排查会自动检查磁盘分区、Windows 目录和引导配置。启用 AI 后，模型还能根据故障描述与实际检查结果，选择补查可用空间、引导源文件或启动日志信息，并解释下一步建议。

## 下载 1.2

| 下载 | 用途 |
| --- | --- |
| [工作机端 · Windows x64](https://github.com/loploopwang-thu/RescueAgent/releases/download/v1.2.0/RescueAgent-Workstation-1.2-x64.zip) | 内含运行环境，解压后双击 `Start.cmd` |
| [U 盘端 · WinPE x64](https://github.com/loploopwang-thu/RescueAgent/releases/download/v1.2.0/RescueAgent-WinPE-1.2-x64.zip) | 解压到已有的可写 PE 启动盘，在 PE 中运行 `RescuePE.exe` |

## 快速使用

1. 两台电脑接入同一可信内网。在故障机选择网卡，将显示的 B IP 和 B 码填到工作机，点击「通过 SSH 连接」。
2. 在故障机核对连接来源并输入 A 码。连接后即可「基本只读排查」。
3. 如需 AI，在「模型配置」中填写协议、API 地址、模型 ID 与密钥，测试并保存，再点击「让 AI 排查」。

模型支持 Chat Completions、Responses 和 Anthropic Messages。API 密钥仅在工作机进程中保留。向外部服务发送诊断摘要前会请你确认。

请仅在授权设备上使用，提前备份重要数据。执行修复需要故障机现场确认，程序会先备份并校验 EFI 文件。完成后请重启验证。
