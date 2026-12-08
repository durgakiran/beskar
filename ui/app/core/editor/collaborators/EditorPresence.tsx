import { Avatar, Flex, HoverCard, Text } from "@radix-ui/themes";

export interface Collaborator {
    id: string;
    name: string;
    /** From Yjs awareness when peers publish it (older clients may omit). */
    email?: string;
    color?: string;
}

export function EditorPresence({ collaborators }: { collaborators: Collaborator[] }) {
    const visibleCollaborators = collaborators.slice(0, 3);
    const label = collaborators.length ? `${collaborators.length} editing` : "Solo editing";
    const names = collaborators.map(({ name }) => name).join(", ");
    return (
        <Flex className="document-editor-presence" align="center" gap="2" role="group"
            aria-label={label}>
            {visibleCollaborators.length ? (
                <Flex align="center" style={{ marginRight: "4px" }}>
                    {visibleCollaborators.map((collaborator, index) => (
                        <HoverCard.Root key={collaborator.id} openDelay={120} closeDelay={100}>
                            <HoverCard.Trigger>
                                <span
                                    className="document-editor-collaborator"
                                    aria-label={`${collaborator.name} profile`}
                                    style={{
                                        position: "relative",
                                        marginLeft: index === 0 ? 0 : -6,
                                        display: "inline-block",
                                        lineHeight: 0,
                                        cursor: "default",
                                        verticalAlign: "middle",
                                    }}
                                >
                                    <Avatar
                                        fallback={collaborator.name.charAt(0).toUpperCase()}
                                        radius="full"
                                        size="2"
                                        style={{
                                            backgroundColor: collaborator.color || "#f1eff4",
                                            color: "#221f26",
                                            border: "2px solid white",
                                        }}
                                    />
                                </span>
                            </HoverCard.Trigger>
                            <HoverCard.Content
                                size="2"
                                side="top"
                                sideOffset={8}
                                style={{ minWidth: 220, maxWidth: 280 }}
                            >
                                <Flex gap="3" align="start">
                                    <Avatar
                                        fallback={collaborator.name.charAt(0).toUpperCase()}
                                        radius="full"
                                        size="2"
                                        style={{
                                            backgroundColor: collaborator.color || "#f1eff4",
                                            color: "#221f26",
                                            border: "2px solid white",
                                            flexShrink: 0,
                                        }}
                                    />
                                    <Flex direction="column" gap="1" style={{ minWidth: 0 }}>
                                        <Text size="2" weight="medium" className="text-[#221f26]">
                                            {collaborator.name}
                                        </Text>
                                        {collaborator.email ? (
                                            <Text size="1" className="text-[#605c67] break-all">
                                                {collaborator.email}
                                            </Text>
                                        ) : (
                                            <Text size="1" className="text-[#898492]">
                                                Email not shared
                                            </Text>
                                        )}
                                    </Flex>
                                </Flex>
                            </HoverCard.Content>
                        </HoverCard.Root>
                    ))}
                </Flex>
            ) : null}
            <Text size="2" className="document-editor-presence-label text-[#898492]" title={names}>
                {label}
            </Text>
        </Flex>
    );
}
