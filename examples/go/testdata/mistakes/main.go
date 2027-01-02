// Command mistakes doesn't compile. Every line marked "error" has to be reported.
package main

import "github.com/ewanharris/openfga-typegen/examples/go/fga"

func main() {
	doc := fga.Document("readme")

	doc.Viewr()                                                               // error: no such relation
	doc.CanView().Tuple(fga.User("anne"))                                     // error: computed, so it can't be written
	doc.CanView().Delete(fga.User("anne"))                                    // error: the same for deletes
	doc.Viewer().Tuple(fga.Folder("plans"))                                   // error: folders can't be viewers
	doc.Viewer().Tuple(fga.Group("eng"))                                      // error: needs Member()
	doc.Viewer().Tuple("user:anne")                                           // error: plain string
	doc.Parent().Tuple("plans")                                               // error: plain string, with one type allowed
	doc.Editor().Tuple(fga.UserWildcard{})                                    // error: editors can't be everyone
	doc.TempViewer().Tuple(fga.User("anne"))                                  // error: needs a condition
	doc.Viewer().TupleWithNonExpired(fga.UserWildcard{}, fga.NonExpired{})    // error: no wildcard with this condition
	doc.Viewer().TupleWithNonExpired(fga.User("a"), fga.NonExpired{Until: 1}) // error: no such parameter
	doc.CanView().Check(fga.User("a"), fga.User("b"))                         // error: not a condition
	doc.CanView().Check("user:anne")                                          // error: plain string
}
