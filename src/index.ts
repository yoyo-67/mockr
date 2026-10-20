export { mockr } from './server.js';
export { tui } from './tui.js';
export { delay, auth, logger, errorInjection } from './middleware.js';
export { createRecorder } from './recorder.js';
export { generateInterface, urlToTypeName, urlToFileName } from './type-generator.js';
export type {
  MockrRequest,
  MockrServer,
  MockrConfig,
  EndpointHandle,
  EndpointDef,
  EndpointDelay,
  HandlerContext,
  HandlerResult,
  Middleware,
  ScenarioSetup,
  EndpointInfo,
  ParseableSchema,
} from './types.js';
export type { EndpointDelayControl } from './endpoint-handle.js';
export { handler, isHandlerSpec, HANDLER_SPEC_BRAND } from './handler.js';
export type { HandlerSpec } from './handler.js';
export { ws, isWsSpec, WS_SPEC_BRAND } from './ws.js';
export type { WsSpec, WsEndpoint, WsHandle, WsClient, WsFactoryOpts, WsConnectCtx, WsMessageCtx, WsCloseCtx } from './ws.js';
export { endpoints } from './endpoints-helper.js';
export { mockGroup } from './mock-group.js';
export type { MockGroup, MockGroupOptions, VerbFn, VerbSpec, PathParams, GroupBody, TypedResult } from './mock-group.js';
export type { ScenarioSite, ScenarioSiteState } from './scenario-registry.js';
export type { TempScenario, TempScenarioMatch, TempScenarioResponse } from './temp-scenarios.js';
export type { DataLoader } from './mock-group.js';
export { jsonParam, jsonArrayParam } from './query-params.js';
export { factory } from './factory.js';
export { lintEndpoints } from './lint.js';
export { file, isFileRef, getFilePath, FILE_REF_BRAND } from './file.js';
export type { FileRef } from './file.js';
export { createListHandle } from './list-handle.js';
export type { ListHandle, ListHandleOptions } from './list-handle.js';
export { createRecordHandle } from './record-handle.js';
export type { RecordHandle } from './record-handle.js';
export { createEndpointHandle } from './endpoint-handle.js';
export type { EndpointHandleOptions } from './endpoint-handle.js';
export type {
  Recorder,
  RecorderOptions,
  RecordedEntryMeta,
  SessionMeta,
  RecordInput,
} from './recorder.js';
export { createMemorySessionStore } from './memory-session.js';
export type {
  MemorySession,
  MemorySessionStore,
  CachedResponse,
  SessionMode,
  SessionInfo as MemorySessionStoreInfo,
} from './memory-session.js';
export type { MemorySessionInfo, MemorySessionEntry } from './types.js';

/**
 * @deprecated Prefer `mockGroup<E>().data(url, seed)`, which types the seed
 * against the URL's declared type. This helper will be removed in a future major.
 */
export function typedData<T>(data: T[]): T[] {
  return data;
}
