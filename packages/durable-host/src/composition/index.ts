// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export { parseManifest, validateRegistry, resolveProfile } from './manifest.js';
export type { ExtensionManifest, InstalledExtension, ExtensionDocument } from './manifest.js';
export { ExtensionRegistry } from './registry.js';
export { gateHashes, validGate, ExtensionGateStore } from './gates.js';
export type { GateInputs, GateHashes, GateResults, ExtensionGateRecord } from './gates.js';
export { parseExtensionSettings, ExtensionSettingsFile } from './settings.js';
export { parseOperationExposure, initializeDeferredTools, initializeExistingDeferredTools } from './exposure.js';
export type { OperationExposureSettings } from './exposure.js';
export type { ExtensionPackage, ExtensionSettings, ExtensionSettingsOptions } from './settings.js';
export { ConversationComposition, ExtensionProfileDoc } from './conversations.js';
export type { ConversationCompositionOptions, ExtensionProfileChange } from './conversations.js';
export { ConversationAdmission } from './admission.js';
export type { ConversationAdmissionInput, ConversationAdmissionOptions } from './admission.js';
export { startExtensionSettings } from './start-settings.js';
export type { StartExtensionSettingsOptions } from './start-settings.js';
