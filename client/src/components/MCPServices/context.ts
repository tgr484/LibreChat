import { createContext } from 'react';
import type { TInterfaceConfig } from 'librechat-data-provider';

export const MCPServiceViewsContext = createContext<TInterfaceConfig['mcpServiceViews']>(undefined);
