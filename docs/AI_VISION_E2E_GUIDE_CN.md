# AI 视觉元素查找 — 端到端调试操作手册（新手版）

> 本文档面向完全不了解 MCP 和 Node.js 的新手，手把手带你从零开始，验证 AI 视觉元素查找功能（`appium_ai` action=find_element + `appium_gesture` action=tap）的完整端到端流程。

---

## 1. 你需要了解的基本概念

**MCP 是什么？**
MCP（Model Context Protocol）是一种让 AI 助手调用外部工具的协议。这个仓库把 Appium（手机自动化框架）封装成了一组 MCP 工具，让 AI 可以直接操控手机。

**MCP Inspector 是什么？**
MCP Inspector 是官方提供的调试工具，它会启动一个网页界面，让你可以手动调用任意 MCP 工具、查看输入输出，就像 Postman 之于 HTTP 接口一样。**不需要连接 AI 助手，直接在浏览器里测试。**

**AI 视觉查找是什么？**
传统方式需要写 XPath 或 ID 来定位元素。AI 模式只需要用自然语言描述，比如 "右上角的搜索按钮"，系统会截图发给视觉大模型，大模型返回元素的坐标，然后自动点击。

**整体调用链路：**
```
你的描述
  → appium_ai (action=find_element)
    → 截图当前手机屏幕
    → 压缩图片
    → 调用视觉大模型 API
    → 解析返回的坐标 bbox
    → 返回 ai-element:x,y:x1,y1,x2,y2 格式的 UUID
  → appium_gesture (action=tap, elementUUID=ai-element:...)
    → 用 W3C Actions API 在坐标处点击
```

---

## 2. 前置准备

### 2.1 安装 Node.js

请使用[项目支持的 Node.js 版本](getting-started.md#prerequisites)，运行以下命令检查本地版本。

```bash
node --version
```

如果没有安装，请访问 [Node.js 官网](https://nodejs.org/) 下载安装。

### 2.2 克隆并构建项目

```bash
# 克隆项目
git clone https://github.com/appium/appium-mcp.git
cd appium-mcp

# 安装依赖
npm install

# 构建项目
npm run build
```

`npm run build` 会把 TypeScript 源码编译到 `packages/appium-mcp/dist/` 目录。**每次修改源码后都需要重新 build。**

构建成功的标志：命令正常退出，`packages/appium-mcp/dist/index.js` 文件存在。

```bash
# 验证构建产物存在
ls packages/appium-mcp/dist/index.js
```

### 2.3 配置 ADB（Android 必需）

**重要**：确保你的 ADB 版本统一，避免版本不匹配问题。

1. **检查当前 ADB 版本：**
   ```bash
   adb --version
   adb devices
   ```

2. **如果看到版本不匹配警告：**
   ```
   adb server version (41) doesn't match this client (40); killing...
   ```
   
   说明你的 ADB client 和 server 版本不一致，需要统一。

3. **推荐方案：使用 Android SDK 中的 ADB**
   
   确保 `ANDROID_HOME` 环境变量正确设置：
   ```bash
   # macOS/Linux
   export ANDROID_HOME=~/Library/Android/sdk
   export PATH=$ANDROID_HOME/platform-tools:$PATH
   
   # 验证
   which adb
   # 应该输出：/Users/yourname/Library/Android/sdk/platform-tools/adb
   ```

4. **重启 ADB server：**
   ```bash
   adb kill-server
   adb start-server
   adb devices
   ```

5. **验证设备连接：**
   ```bash
   adb devices
   # 应该看到：
   # List of devices attached
   # d49f6aaf    device
   ```

## 3. 环境变量配置

AI 查找功能通过环境变量读取配置。以下是完整的变量说明：

| 变量名 | 是否必填 | 说明 | 示例值 |
|--------|---------|------|--------|
| `AI_VISION_ENABLED` | **必填** | 必须为 `true`，否则 `appium_ai` 不会注册 | `true` |
| `AI_VISION_API_BASE_URL` | **必填** | 视觉模型 API 的基础地址 | example use dashscope, you can also use openrouter, etc.: `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `AI_VISION_API_KEY` | **必填** | API 认证密钥 | `sk-xxxxxxxxxxxxxxxx` |
| `AI_VISION_MODEL` | 选填 | 模型名称，默认 `Qwen3-VL-235B-A22B-Instruct` | `Qwen3-VL-235B-A22B-Instruct` |
| `AI_VISION_COORD_TYPE` | 选填 | 坐标类型，默认 `normalized`（0-1000 归一化）| `normalized` 或 `absolute` |
| `AI_VISION_IMAGE_MAX_WIDTH` | 选填 | 图片压缩最大宽度，默认 `1080` | `1080` |
| `AI_VISION_IMAGE_QUALITY` | 选填 | JPEG 压缩质量 1-100，默认 `80` | `80` |
| `ANDROID_HOME` | Android 必填 | Android SDK 路径 | `/Users/yourname/Library/Android/sdk` |

**各提供商的 AI_VISION_API_BASE_URL：**

```bash
# 阿里云 DashScope（Qwen 系列）
AI_VISION_API_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1

# Google AI（Gemini）
AI_VISION_API_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai

# OpenAI（GPT-4o）
AI_VISION_API_BASE_URL=https://api.openai.com/v1
```

---

## 4. 启动方式选择

在仓库外创建 `$HOME/.appium-mcp-vision.env`，填入自己的模型服务配置和 SDK 路径。
请仅允许当前用户读取该文件。Appium MCP 的 Node 进程直接读取此文件，
无需把密钥写到 Inspector 命令行或 VS Code 配置中。

```dotenv
AI_VISION_ENABLED=true
AI_VISION_API_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
AI_VISION_API_KEY=YOUR_API_KEY
AI_VISION_MODEL=Qwen3-VL-235B-A22B-Instruct
ANDROID_HOME=/absolute/path/to/Android/sdk
```

### 命令行

在仓库根目录执行以下命令。

```sh
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### VS Code

把以下配置加入 `.vscode/launch.json` 的 `configurations` 数组。
在“运行和调试”中选择 **Appium MCP Inspector** 并按 F5。

```json
{
  "name": "Appium MCP Inspector",
  "type": "node",
  "request": "launch",
  "runtimeExecutable": "npx",
  "runtimeArgs": [
    "@modelcontextprotocol/inspector@2", "--", "node",
    "--env-file=${userHome}/.appium-mcp-vision.env", "packages/appium-mcp/dist/index.js"
  ],
  "cwd": "${workspaceFolder}",
  "console": "integratedTerminal",
  "preLaunchTask": "npm: build"
}
```

## 5. 第一阶段：用 MCP Inspector 验证工具注册

1. 保持终端运行。使用 [Inspector v2](https://github.com/modelcontextprotocol/inspector/blob/main/docs/v1-to-v2-migration.md) 自动打开的页面，或打开终端中 **MCP Inspector Web is up and running at** 下方的完整网址。网页默认使用 `6274` 端口。网址可能包含 `MCP_INSPECTOR_API_TOKEN`，请勿分享。
2. 选择命令行指定的 `node` 标准输入输出（stdio）服务器。如有提示，点击连接。Inspector 会使用第 4 章的环境文件启动 `packages/appium-mcp/dist/index.js`。
3. 打开 **Tools**，选择 `appium_ai` 并查看输入参数。验证工具注册时无需创建设备会话。

**验证要点：**
- ✅ `action` 包含 `find_element`
- ✅ `instruction` 是自然语言描述，`find_element` 时必填
- ✅ `appium_gesture` 工具存在 `action` 和 `elementUUID` 参数

**这一步验证了：AI 查找功能已经正确注册到 MCP 服务器中。**

---

## 6. 第二阶段：连接真实设备做端到端测试

> **目标**：连接 Android 设备，完整跑通 "选择平台 → 创建会话 → AI 查找 → AI 点击" 的全链路。

### 6.1 准备 Android 设备

**方式一：使用 Android Studio 模拟器**

1. 打开 Android Studio → Tools → Device Manager
2. 创建一个虚拟设备（推荐 Pixel 6，API 33）
3. 点击启动按钮，等待模拟器完全启动

**方式二：命令行启动已有模拟器**

```bash
# 查看可用模拟器列表
emulator -list-avds

# 启动指定模拟器（替换 Pixel_6_API_33 为你的模拟器名）
emulator -avd Pixel_6_API_33
```

**验证模拟器已连接：**

```bash
adb devices
```

输出应该包含类似：
```
List of devices attached
emulator-5554   device
```

### 6.2 配置 capabilities.json（可选）

如果需要自定义设备配置，在项目根目录创建 `capabilities.json`：

```json
{
  "android": {
    "appium:deviceName": "Android Device",
    "appium:platformVersion": "13.0",
    "appium:automationName": "UiAutomator2",
    "appium:appPackage": "com.android.settings",
    "appium:appActivity": ".Settings"
  }
}
```

> **提示**：这里使用 Android 系统自带的"设置"应用作为测试目标，不需要额外安装 APK。

要使用此文件，请在环境文件中将 `CAPABILITIES_CONFIG` 设为该文件的绝对路径，然后重启 Inspector。

### 6.3 确保 Inspector 正在运行

如果 Inspector 还没启动，请按第 4 章「启动方式选择」中的步骤启动。

### 6.4 步骤一：选择设备

在 Inspector 中调用 `select_device`：

```json
{
  "platform": "android"
}
```

只连接了一台 Android 设备时，会直接选中它。多于一台时，工具会列出设备，再用 `deviceUdid` 调用一次。

**预期返回：**
```
{
  "message": "✅ Device selected: d49f6aaf",
  "instructions": "🚀 You can now create a session by calling appium_session_management with action=create and:",
  "platform": "android",
  "capabilities": {
    "appium:udid": "d49f6aaf"
  }
}
```

**执行时间：** 约 2-5 秒（首次可能需要初始化 ADB）

### 6.5 步骤二：创建 Appium Session

调用 `appium_session_management`：

```json
{
  "action": "create",
  "platform": "android"
}
```

**预期返回：**
```
ANDROID session created successfully with ID: 40c59fdc-a268-45ae-b509-6ee8a24b93ad
```

**执行时间：** 约 10-15 秒（首次需要安装 Appium Settings 和 UiAutomator2 Server）

**观察设备：** 设备屏幕应该会显示当前应用（如果配置了 appPackage）或保持在主屏幕。

### 6.6 步骤三：截图确认当前屏幕

调用 `appium_screenshot`：

```json
{}
```

**预期返回：**
```
Screenshot saved to /Users/yourname/Desktop/code/github/appium-mcp/screenshot_20260311_162945.png
```

**验证：** 打开截图文件，确认显示的是设备当前屏幕内容。

**这一步非常重要**，因为 AI 查找会基于这个截图来定位元素。

### 6.7 步骤四：使用 AI 查找元素

调用 `appium_ai`：

```json
{
  "action": "find_element",
  "instruction": "搜索按钮"
}
```

**执行时间：** 约 5-15 秒（视觉模型需要处理时间）

**预期返回：**
```
elementId 'ai-element:540,156:42,130,1038,182'
Successfully found "Search" at coordinates (540, 156) using AI vision.
```

**返回值解析：**
- `"Search"` — 大模型识别到的元素文字
- `(540, 156)` — 元素中心点坐标（像素）
- `ai-element:540,156:42,130,1038,182` — 特殊格式的 UUID

**复制这个 UUID**，下一步会用到。

### 6.8 步骤五：点击 AI 找到的元素

调用 `appium_gesture`，`action` 设为 `tap`，并传入上一步返回的 UUID：

```json
{
  "action": "tap",
  "elementUUID": "ai-element:540,156:42,130,1038,182"
}
```

**预期返回：**
```
Successfully tapped at AI element coordinates (540, 156).
```

**观察设备：** 对应位置的元素应该被点击，UI 应该有相应变化（如搜索框被激活）。

### 6.9 步骤六：清理 Session

测试完成后，调用 `appium_session_management` 关闭 Session：

```json
{
  "action": "delete"
}
```

**预期返回：**
```
Active session deleted successfully.
```

---

## 7. 常见错误排查

### 错误 1：`AI_VISION_ENABLED=true but required env vars are missing`

**原因**：`AI_VISION_ENABLED` 为 `true`，但没有设置 `AI_VISION_API_BASE_URL` 或 `AI_VISION_API_KEY`，服务器无法启动。

检查环境文件中的三个必填视觉配置项，然后按照第 4 章的步骤重启 Inspector。

### 错误 2：`Vision API call failed: HTTP 401`

**原因**：API Token 无效或过期。

**解决**：
1. 检查 `AI_VISION_API_KEY` 是否正确复制（注意不要有多余空格）
2. 登录对应平台控制台，确认 API Key 状态正常
3. 确认 `AI_VISION_API_BASE_URL` 与 API Key 的提供商匹配

### 错误 3：`Vision API call failed: HTTP 429`

**原因**：API 调用频率超限。

**解决**：等待 1-2 分钟后重试，或检查账户的 QPS 限制。

### 错误 4：`Failed to parse bbox from vision model response`

**原因**：大模型返回的格式不符合预期，无法解析坐标。

**解决**：
1. 确认使用的模型支持视觉输入（Vision 模型）
2. 尝试更换模型，如从 `Qwen3-VL-235B-A22B-Instruct` 换为 `gpt-4o`
3. 检查 `AI_VISION_COORD_TYPE` 是否与模型输出格式匹配

### 错误 5：`No driver found`

**原因**：还没有创建 Appium Session，或 Session 已过期。

**解决**：先调用 `appium_session_management`，`action` 设为 `create`，再调用 AI 查找工具。

### 错误 6：`Failed to get image dimensions from screenshot`

**原因**：截图失败，或图片格式异常。

**解决**：
1. 确认 Appium Session 正常（模拟器/真机已连接）
2. 先调用 `appium_screenshot` 确认截图功能正常

### 错误 7：`Cannot connect to Appium server`

本地 Android 流程使用内置的 UiAutomator2 驱动。创建会话时请省略 `remoteServerUrl`，
并通过 `adb devices` 确认目标设备已连接。使用远程会话时，请从运行 MCP 的主机检查
Appium 服务器的地址、基础路径和网络连接。详见[会话设置](getting-started.md#start-a-session)。

### 错误 8：`adb: command not found`

**原因**：`ANDROID_HOME` 环境变量未设置，或 Android SDK 未安装。

**解决**：
```bash
# macOS/Linux，找到你的 Android SDK 路径
ls ~/Library/Android/sdk/platform-tools/adb

# 设置环境变量（加到 ~/.zshrc 或 ~/.bashrc）
export ANDROID_HOME=~/Library/Android/sdk
export PATH=$PATH:$ANDROID_HOME/platform-tools
```

### 错误 9：`ERR_PACKAGE_PATH_NOT_EXPORTED`

检查 [Node.js 版本要求](getting-started.md#prerequisites)。在仓库根目录安装依赖，
然后通过编译后的入口启动 Inspector。

```sh
npm install
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### 错误 10：选择设备超时

执行 `adb devices -l`，确认目标设备已连接且已授权。检查环境文件中的 `ANDROID_HOME`，
重启 Inspector，再次调用 `select_device`。

### 错误 11：Inspector 无法连接

关闭旧的 Inspector 标签页。检查启动终端的报错，确认 `packages/appium-mcp/dist/index.js` 和环境文件都存在，
然后打开本次启动时输出的完整网址。若页面要求输入代理令牌，请使用第 4 章的 v2 命令重新启动。

## 8. 验证成功的判断标准

### 第一阶段（MCP Inspector 工具注册验证）成功标准

- [x] Inspector 能打开终端输出的网址。
- [x] 工具列表中能看到 `appium_ai`
- [x] `appium_ai` 的 `action` 包含 `find_element`，且该动作需要 `instruction`

### 第二阶段（端到端测试）成功标准

- [x] `appium_session_management` action=create 返回 Session ID，模拟器或真机上的 App 成功打开
- [x] `appium_ai` 返回包含 `ai-element:` 前缀的 UUID，且坐标合理
- [x] `appium_gesture`（action=tap）返回 `Successfully tapped at AI element coordinates`
- [x] 观察模拟器/真机屏幕，对应位置的元素确实被点击（UI 发生变化）

### 完整成功的输出示例

```
# appium_ai 成功输出
elementId 'ai-element:540,156:42,130,1038,182'
Successfully found "Search" at coordinates (540, 156) using AI vision.

# appium_gesture (action=tap) 成功输出
Successfully clicked at coordinates (540, 156) using AI-found element
```

---

## 9. 附录：快速参考

### 重启 Inspector

```sh
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### 工具调用顺序速查

```
1. select_device      → 选择 android 或 ios
2. appium_session_management (action=create) → 创建 Appium Session（打开 App）
3. appium_screenshot  → 截图确认当前屏幕
4. appium_ai (action=find_element) → AI 查找元素，获取 UUID
5. appium_gesture (action=tap, elementUUID=ai-element:...) → 点击 AI 找到的元素
6. appium_session_management (action=delete) → 关闭 Session
```

### AI 查找的 UUID 格式说明

```
ai-element:540,156:42,130,1038,182
           ↑   ↑   ↑   ↑   ↑    ↑
           x   y   x1  y1  x2   y2
           (中心点)  (边界框 bbox)
```
