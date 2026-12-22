import { describe, expect, it } from "vitest";

import { givenNameClash } from "@/lib/names/given-name-clash";

describe("givenNameClash", () => {
  it.each([
    ["Jordan Quill", "Julio Marco", "Jordan", "Julio"],
    ["Kan Quill", "Kang", "Kan", "Kang"],
    ["Jian Quill", "Jianguang", "Jian", "Jianguang"],
    ["James Vincent Quill", "Jeremy", "James", "Jeremy"],
    ["Alexandra Quill", "Alexander", "Alexandra", "Alexander"],
  ])("%s against %s: warns", (ours, given, a, b) => {
    expect(givenNameClash([ours], given)).toEqual({ ours: a, theirs: b });
  });

  it.each([
    ["a nickname", "Bob Quill", "Robert"],
    ["a short form of two names", "Alex Quill", "Alexandra"],
    ["an initial on the record", "Heidi Quill", "H. Allison"],
    ["an initial in ours", "J. Travis Quill", "John"],
    ["one word shared", "Kai-Ming Quill", "Kai Ming Gregory"],
    ["a middle name used first", "Osman Alp Quill", "Alp"],
    ["accents", "José Quill", "Jose"],
    ["names swapped on the record", "Mei Quill", "Quill"],
    ["no public given name", "Mei Quill", null],
    ["a script we cannot compare as initials only", "Mei Quill", "."],
  ])("%s: quiet", (_, ours, given) => {
    expect(givenNameClash([ours], given)).toBeNull();
  });

  it("reads every name we hold, and is quiet with none", () => {
    expect(givenNameClash(["Fei Quill", "Ariel Quill"], "Fei")).toBeNull();
    expect(givenNameClash([null, ""], "Fei")).toBeNull();
  });
});
