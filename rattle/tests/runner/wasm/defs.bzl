# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

load("//bazel:rules.bzl", "CrateInfo")

def _wasm_bodies_impl(ctx):
    crate = ctx.attr.crate[CrateInfo]
    files = crate.bodies.to_list()
    own = [file for file in files if file.owner == ctx.attr.crate.label]
    if not ctx.attr.below:
        return [DefaultInfo(files = depset(own))]

    # The crate's own file comes first, since the program takes the first file's limits.
    below = [file for file in files if file.owner != ctx.attr.crate.label]
    return [DefaultInfo(files = depset(own + below, order = "preorder"))]

wasm_bodies = rule(
    implementation = _wasm_bodies_impl,
    attrs = {
        "crate": attr.label(mandatory = True, providers = [CrateInfo]),
        "below": attr.bool(doc = "Also give the bodies files of the crates below it, after its own."),
    },
)
