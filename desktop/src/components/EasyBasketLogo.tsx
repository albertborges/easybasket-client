import React from "react";

interface Props {
  size?: number;
}

export const EasyBasketLogo: React.FC<Props> = ({ size = 36 }) => (
  <img
    src="./easybasket-logo.png"
    alt="EasyBasket"
    width={size}
    height={size}
    draggable={false}
    style={{
      width: size,
      height: size,
      borderRadius: Math.round(size * 0.24),
      display: "block",
      flexShrink: 0,
      boxShadow: "0 4px 14px rgba(16, 185, 129, 0.22)",
    }}
  />
);
