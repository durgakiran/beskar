import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Outlet } from "react-router-dom";
import WorkspaceRail from "./WorkspaceRail";

const RailActionsContext = createContext<HTMLElement | null>(null);

export function WorkspaceRailActions({ children }: { children: ReactNode }) {
    const target = useContext(RailActionsContext);
    return target ? createPortal(children, target) : null;
}

export default function SpaceLayout() {
    const [railActions, setRailActions] = useState<HTMLDivElement | null>(null);
    return (
        <RailActionsContext.Provider value={railActions}>
            <div className="isolate flex h-dvh w-full overflow-hidden bg-[var(--background)]">
                <WorkspaceRail actions={<div className="contents" ref={setRailActions} />} />
                <div className="relative z-0 min-h-0 min-w-0 flex-1 overflow-auto">
                    <Outlet />
                </div>
            </div>
        </RailActionsContext.Provider>
    );
}
