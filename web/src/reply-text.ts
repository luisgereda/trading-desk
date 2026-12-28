import { createContext, useContext } from "react";

/**
 * The whole text of the desk reply being drawn, debate block included. A code block plugin
 * sees only its own lines; the Buy/Sell block reads this to brief the team call.
 */
export const ReplyTextContext = createContext("");

export const useReplyText = (): string => useContext(ReplyTextContext);
