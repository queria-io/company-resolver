export function signature(fields) {
    return fields
        .slice(1)
        .map((c) => [c.name, c.type ?? "", c.converted_type ?? "", c.repetition_type ?? ""]);
}
export function validateColumns(fields, expected, name) {
    if (expected && JSON.stringify(signature(fields)) !== JSON.stringify(expected))
        throw Error("incompatible columns " + name);
}
