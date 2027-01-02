"""Mistakes that mypy and pyright have to report, on every line marked "error"."""

import fga

doc = fga.Document("readme")
bob = fga.User("bob")

doc.viewr  # error: no such relation
doc.can_view.tuple(bob)  # error: computed, so it can't be written
doc.can_view.delete(bob)  # error: the same for deletes
doc.viewer.tuple(fga.Folder("plans"))  # error: folders can't be viewers
doc.viewer.tuple(fga.Group("eng"))  # error: needs .member
doc.viewer.tuple("user:bob")  # error: plain string
doc.editor.tuple(fga.UserWildcard())  # error: editors can't be everyone
doc.temp_viewer.tuple(bob)  # error: needs a condition
doc.viewer.tuple(fga.UserWildcard(), fga.NonExpired())  # error: no wildcard with this condition
doc.viewer.tuple(bob, None)  # error: not a condition
fga.NonExpired(until=1)  # error: no such parameter
fga.NonExpired(expires_at="2030-01-01")  # error: not a datetime
doc.can_view.check(bob, bob)  # error: not a condition
doc.can_view.check("user:bob")  # error: plain string
fga.User(1)  # error: not a str
fga.DocumentViewer(bob)  # error: only for documents
fga.list_document_can_view(bob, fga.InlineExpression("true"))  # error: this model doesn't use it
