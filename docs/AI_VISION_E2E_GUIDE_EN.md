# AI Vision Element Finding — End-to-End Debugging Guide (Beginner's Edition)

> This document is designed for complete beginners who are unfamiliar with MCP and Node.js. It will guide you step-by-step from scratch to verify the complete end-to-end process of AI vision element finding (`appium_ai` action=find_element + `appium_gesture` action=tap).

---

## Table of Contents

1. [Basic Concepts You Need to Know](#1-basic-concepts-you-need-to-know)
2. [Prerequisites](#2-prerequisites)
3. [Environment Variable Configuration](#3-environment-variable-configuration)
4. [Launch Method Selection](#4-launch-method-selection)
5. [Phase 1: Verify Tool Registration with MCP Inspector](#5-phase-1-verify-tool-registration-with-mcp-inspector)
6. [Phase 2: Connect Real Device for End-to-End Testing](#6-phase-2-connect-real-device-for-end-to-end-testing)
7. [Common Error Troubleshooting](#7-common-error-troubleshooting)
8. [Success Verification Criteria](#8-success-verification-criteria)
9. [Appendix: Quick Reference](#9-appendix-quick-reference)

---

## 1. Basic Concepts You Need to Know

**What is MCP?**
MCP (Model Context Protocol) is a protocol that allows AI assistants to call external tools. This repository wraps Appium (mobile automation framework) into a set of MCP tools, enabling AI to directly control mobile devices.

**What is MCP Inspector?**
MCP Inspector is an official debugging tool that launches a web interface, allowing you to manually call any MCP tool and view input/output, similar to how Postman works for HTTP APIs. **No need to connect to an AI assistant; test directly in the browser.**

**What is AI Vision Finding?**
Traditional methods require writing XPath or ID to locate elements. AI mode only needs natural language descriptions, such as "search button in the upper right corner". The system will take a screenshot and send it to a vision model, which returns the element's coordinates, then automatically clicks it.

**Overall Call Chain:**
```
Your description
  → appium_ai (action=find_element)
    → Screenshot current device screen
    → Compress image
    → Call vision model API
    → Parse returned bbox coordinates
    → Return UUID in format ai-element:x,y:x1,y1,x2,y2
  → appium_gesture (action=tap, elementUUID=ai-element:...)
    → Tap at coordinates using W3C Actions API
```

---

## 2. Prerequisites

### 2.1 Install Node.js

Use a [supported Node.js version](getting-started.md#prerequisites). Check your installation with

```bash
node --version
```

If not installed, visit [Node.js official website](https://nodejs.org/) to download and install.

### 2.2 Clone and Build the Project

```bash
# Clone the project
git clone https://github.com/appium/appium-mcp.git
cd appium-mcp

# Install dependencies
npm install

# Build the project
npm run build
```

`npm run build` compiles TypeScript source code to the `packages/appium-mcp/dist/` directory. **You need to rebuild after every source code modification.**

Build success indicator: Command exits normally, `packages/appium-mcp/dist/index.js` file exists.

```bash
# Verify build artifacts exist
ls packages/appium-mcp/dist/index.js
```

### 2.3 Configure ADB (Required for Android)

**Important**: Ensure your ADB version is unified to avoid version mismatch issues.

1. **Check current ADB version:**
   ```bash
   adb --version
   adb devices
   ```

2. **If you see version mismatch warning:**
   ```
   adb server version (41) doesn't match this client (40); killing...
   ```
   
   This means your ADB client and server versions are inconsistent and need to be unified.

3. **Recommended solution: Use ADB from Android SDK**
   
   Ensure `ANDROID_HOME` environment variable is correctly set:
   
   ```bash
   # macOS/Linux
   export ANDROID_HOME=~/Library/Android/sdk
   export PATH=$PATH:$ANDROID_HOME/platform-tools
   
   # Add to ~/.zshrc or ~/.bashrc for persistence
   echo 'export ANDROID_HOME=~/Library/Android/sdk' >> ~/.zshrc
   echo 'export PATH=$PATH:$ANDROID_HOME/platform-tools' >> ~/.zshrc
   source ~/.zshrc
   ```

4. **Restart ADB server:**
   ```bash
   adb kill-server
   adb start-server
   adb devices
   ```

5. **Verify version is unified:**
   ```bash
   adb --version
   # Should show the same version as Android SDK's ADB
   ```

### 2.4 Use the embedded driver

This local Android walkthrough uses the bundled UiAutomator2 driver. Omit `remoteServerUrl`
when creating the session. You can skip installing and starting a separate Appium server.
See [session setup](getting-started.md#start-a-session) for remote devices.

---

## 3. Environment Variable Configuration

AI vision finding requires calling a vision model API. You need to configure the following environment variables:

### 3.1 Required Environment Variables

| Variable | Description | Example |
|----------|-------------|---------|
| `AI_VISION_ENABLED` | Must be `true`, otherwise `appium_ai` is not registered | `true` |
| `AI_VISION_API_BASE_URL` | Vision model API endpoint | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `AI_VISION_API_KEY` | API Key | `sk-xxxxxxxxxxxxxxxx` |
| `AI_VISION_MODEL` | Model name (optional, default `Qwen3-VL-235B-A22B-Instruct`) | `Qwen3-VL-235B-A22B-Instruct` |
| `ANDROID_HOME` | Android SDK path | `/Users/yourname/Library/Android/sdk` |

### 3.2 Supported Vision Model Providers

This project supports any OpenAI-compatible vision model API, including:

- **Alibaba Cloud DashScope** (Qwen series)
  - AI_VISION_API_BASE_URL: `https://dashscope.aliyuncs.com/compatible-mode/v1`
  - Models: `Qwen3-VL-235B-A22B-Instruct`, `qwen-vl-max`, etc.

- **OpenAI**
  - AI_VISION_API_BASE_URL: `https://api.openai.com/v1`
  - Models: `gpt-4o`, `gpt-4-vision-preview`

- **Alibaba Internal FAI API**
  - AI_VISION_API_BASE_URL: `https://xxxxxxx` (internal address)
  - Models: Custom internal models

- **Other OpenAI-compatible APIs**
  - As long as they support the `/v1/chat/completions` endpoint and vision input

### 3.3 Get API Key

**DashScope (Alibaba Cloud):**
1. Visit [DashScope Console](https://dashscope.console.aliyun.com/)
2. Log in and go to "API Key Management"
3. Create a new API Key
4. Copy the `sk-` prefixed key

**OpenAI:**
1. Visit [OpenAI Platform](https://platform.openai.com/)
2. Go to API Keys section
3. Create a new key

---

## 4. Launch Method Selection

Save the following settings in `$HOME/.appium-mcp-vision.env` outside the repository.
Replace the placeholders with your provider settings and SDK path. Keep the file private
and restrict access to your account. Node reads this file in the Appium MCP process,
so the key stays out of the Inspector command line and VS Code configuration.

```dotenv
AI_VISION_ENABLED=true
AI_VISION_API_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
AI_VISION_API_KEY=YOUR_API_KEY
AI_VISION_MODEL=Qwen3-VL-235B-A22B-Instruct
ANDROID_HOME=/absolute/path/to/Android/sdk
```

### Command line

From the repository root, run

```sh
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### VS Code

Add this entry to `configurations` in `.vscode/launch.json`. Select **Appium MCP Inspector**
in Run and Debug and press F5.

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

## 5. Phase 1: Verify Tool Registration with MCP Inspector

1. Leave the terminal running. Use the browser tab opened by [Inspector v2](https://github.com/modelcontextprotocol/inspector/blob/main/docs/v1-to-v2-migration.md) or open the full URL printed under **MCP Inspector Web is up and running at**. The web UI uses port `6274` by default. Keep the URL private because it can contain `MCP_INSPECTOR_API_TOKEN`.
2. Select the supplied `node` stdio server and connect if prompted. Inspector starts `packages/appium-mcp/dist/index.js` with the environment file from section 4.
3. Open **Tools**, select `appium_ai` and inspect its input schema. You can check registration before starting a device session.

**Verification points:**
- ✅ `action` includes `find_element`
- ✅ `instruction` is the natural language description, required for `find_element`
- ✅ `appium_gesture` tool has `action` and `elementUUID` parameters

**This step verifies: AI finding functionality is correctly registered in the MCP server.**

---

## 6. Phase 2: Connect Real Device for End-to-End Testing

> **Goal**: Connect Android device and complete the full chain: "Select platform → Create session → AI find → AI click".

### 6.1 Prepare Android Device

**Method 1: Use Android Studio Emulator**

1. Open Android Studio → Tools → Device Manager
2. Create a virtual device (recommended Pixel 6, API 33)
3. Click start button and wait for emulator to fully launch

**Method 2: Launch Existing Emulator via Command Line**

```bash
# List available emulators
emulator -list-avds

# Start specific emulator (replace Pixel_6_API_33 with your emulator name)
emulator -avd Pixel_6_API_33
```

**Verify emulator is connected:**

```bash
adb devices
```

Output should include something like:
```
List of devices attached
emulator-5554   device
```

### 6.2 Configure capabilities.json (Optional)

If you need to customize device configuration, create `capabilities.json` in project root:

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

> **Tip**: This uses Android's built-in "Settings" app as test target, no need to install additional APK.

To use this file, set `CAPABILITIES_CONFIG` to its absolute path in the environment file and restart Inspector.

### 6.3 Ensure Inspector is Running

If Inspector hasn't started yet, refer to [Chapter 4](#4-launch-method-selection) to start it.

### 6.4 Step 1: Select the device

Call `select_device` in Inspector:

```json
{
  "platform": "android"
}
```

With one connected Android device, that device is selected. With more than one, the tool lists them and you call it again with `deviceUdid`.

**Expected response:**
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

**Execution time:** About 2-5 seconds (first time may need to initialize ADB)

### 6.5 Step 2: Create Appium Session

Call `appium_session_management`:

```json
{
  "action": "create",
  "platform": "android"
}
```

**Expected response:**
```
ANDROID session created successfully with ID: 40c59fdc-a268-45ae-b509-6ee8a24b93ad
```

**Execution time:** About 10-15 seconds (first time needs to install Appium Settings and UiAutomator2 Server)

**Observe device:** Device screen should display the current app (if appPackage is configured) or stay on home screen.

### 6.6 Step 3: Screenshot to Confirm Current Screen

Call `appium_screenshot`:

```json
{}
```

**Expected response:**
```
Screenshot saved to /Users/yourname/Desktop/code/github/appium-mcp/screenshot_20260311_162945.png
```

**Verify:** Open the screenshot file and confirm it shows the device's current screen content.

**This step is very important** because AI finding will use this screenshot to locate elements.

### 6.7 Step 4: Use AI to Find Element

Call `appium_ai`:

```json
{
  "action": "find_element",
  "instruction": "search button"
}
```

**Execution time:** About 5-15 seconds (vision model needs processing time)

**Expected response:**
```
elementId 'ai-element:540,156:42,130,1038,182'
Successfully found "Search" at coordinates (540, 156) using AI vision.
```

**Response breakdown:**
- `"Search"` — Text recognized by the model
- `(540, 156)` — Element center point coordinates (pixels)
- `ai-element:540,156:42,130,1038,182` — Special format UUID

**Copy this UUID**, you'll need it in the next step.

### 6.8 Step 5: Tap AI-Found Element

Call `appium_gesture` with `action=tap` and the UUID from previous step:

```json
{
  "action": "tap",
  "elementUUID": "ai-element:540,156:42,130,1038,182"
}
```

**Expected response:**
```
Successfully tapped at AI element coordinates (540, 156).
```

**Observe device:** The element at that position should be clicked, and UI should change accordingly (e.g., search box activated).

### 6.9 Step 6: Clean Up Session

After testing, call `appium_session_management` to close the session:

```json
{
  "action": "delete"
}
```

**Expected response:**
```
Active session deleted successfully.
```

---

## 7. Common Error Troubleshooting

### Error 1: `AI_VISION_ENABLED=true but required env vars are missing`

**Cause**: `AI_VISION_ENABLED` is `true`, but `AI_VISION_API_BASE_URL` or `AI_VISION_API_KEY` is not set, so the server does not start.

Check all three required vision settings in the environment file, then restart Inspector as shown in section 4.

### Error 2: `Vision API call failed: HTTP 401`

**Cause**: API Token is invalid or expired.

**Solution**:
1. Check if `AI_VISION_API_KEY` is correctly copied (no extra spaces)
2. Log in to the corresponding platform console to confirm API Key status is normal
3. Confirm `AI_VISION_API_BASE_URL` matches the API Key provider

### Error 3: `Vision API call failed: HTTP 429`

**Cause**: API call rate limit exceeded.

**Solution**: Wait 1-2 minutes and retry, or check account's QPS limit.

### Error 4: `Failed to parse bbox from vision model response`

**Cause**: Model's returned format doesn't match expectations, unable to parse coordinates.

**Solution**:
1. Confirm the model supports vision input (Vision model)
2. Try switching models, e.g., from `Qwen3-VL-235B-A22B-Instruct` to `gpt-4o`
3. Check if `AI_VISION_COORD_TYPE` matches the model's output format

### Error 5: `No driver found`

**Cause**: Appium Session not created yet, or Session has expired.

**Solution**: Call `appium_session_management` with `action` set to `create` first, then call the AI finding tool.

### Error 6: `Failed to get image dimensions from screenshot`

**Cause**: Screenshot failed, or image format is abnormal.

**Solution**:
1. Confirm Appium Session is normal (emulator/device is connected)
2. Call `appium_screenshot` first to confirm screenshot functionality works

### Error 7: `Cannot connect to Appium server`

For the local workflow, omit `remoteServerUrl` and check that `adb devices` lists the intended device.
For an explicitly remote session, check the configured Appium server URL, base path and connectivity from the MCP host.

### Error 8: `adb: command not found`

**Cause**: `ANDROID_HOME` environment variable not set, or Android SDK not installed.

**Solution**:
```bash
# macOS/Linux, find your Android SDK path
ls ~/Library/Android/sdk/platform-tools/adb

# Set environment variable (add to ~/.zshrc or ~/.bashrc)
export ANDROID_HOME=~/Library/Android/sdk
export PATH=$PATH:$ANDROID_HOME/platform-tools
```

### Error 9: `ERR_PACKAGE_PATH_NOT_EXPORTED`

Check the [Node.js requirement](getting-started.md#prerequisites). From the repository root,
install the dependencies and start Inspector with the compiled entry point.

```sh
npm install
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### Error 10: Device selection times out

Run `adb devices -l` and confirm the intended device is online and authorized. Check
`ANDROID_HOME` in the environment file. Restart Inspector and retry `select_device`.

### Error 11: Inspector cannot connect

Close any stale Inspector tab. Check the launch terminal for errors, verify that
`packages/appium-mcp/dist/index.js` and the environment file exist, and open the full URL from the current run.
If you see a proxy token prompt, restart with the v2 command in section 4.

## 8. Success Verification Criteria

### Phase 1 (MCP Inspector Tool Registration Verification) Success Criteria

- [x] Inspector opens the URL printed in the terminal.
- [x] Can see `appium_ai` in the tool list
- [x] `appium_ai` `action` includes `find_element`, and `instruction` is required for that action

### Phase 2 (End-to-End Testing) Success Criteria

- [x] `appium_session_management` action=create returns a session ID, and the app opens on the emulator or device
- [x] `appium_ai` returns a UUID with the `ai-element:` prefix, and the coordinates are reasonable
- [x] `appium_gesture` (action=tap) returns `Successfully tapped at AI element coordinates`
- [x] Observe emulator/device screen, element at corresponding position is indeed tapped (UI changes)

### Complete Success Output Example

```
# appium_ai success output
elementId 'ai-element:540,156:42,130,1038,182'
Successfully found "Search" at coordinates (540, 156) using AI vision.

# appium_gesture (action=tap) success output
Successfully tapped at AI element coordinates (540, 156).
```

---

## 9. Appendix: Quick Reference

### Restart Inspector

```sh
npm run build
npx @modelcontextprotocol/inspector@2 -- node --env-file="$HOME/.appium-mcp-vision.env" packages/appium-mcp/dist/index.js
```

### Tool Call Sequence Quick Reference

```
1. select_device      → Select android or ios
2. appium_session_management (action=create) → Create Appium Session (open app)
3. appium_screenshot  → Screenshot to confirm current screen
4. appium_ai (action=find_element) → AI find element, get UUID
5. appium_gesture (action=tap, elementUUID=ai-element:...) → Tap AI-found element
6. appium_session_management (action=delete) → Close session
```

### AI Finding UUID Format Explanation

```
ai-element:540,156:42,130,1038,182
           ↑   ↑   ↑   ↑   ↑    ↑
           x   y   x1  y1  x2   y2
        (center)  (bounding box)
```
