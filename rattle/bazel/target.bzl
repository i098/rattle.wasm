# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

"""The target that a build compiles every crate for, as in `--//bazel:target=wasm64-wasi`."""

load("@bazel_skylib//rules:common_settings.bzl", "BuildSettingInfo")

_DEFAULT = "x86_64-linux"

TARGET_ATTRIBUTES = {
    "_target": attr.label(default = "//bazel:target"),
}

_SETTING = str(Label("//bazel:target"))

def _for_the_compiler_impl(_settings, _attr):
    return {_SETTING: _DEFAULT}

# A tool that builds a wasm64 program runs on the machine that builds it.
for_the_compiler = transition(implementation = _for_the_compiler_impl, inputs = [], outputs = [_SETTING])

def target_words(ctx):
    """Nothing for the default, so that its steps' command lines stay as they were."""
    setting = getattr(ctx.attr, "_target", None)
    name = setting[BuildSettingInfo].value if setting else _DEFAULT
    return [] if name == _DEFAULT else ["--target", name]
