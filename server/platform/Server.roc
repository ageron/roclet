Server :: [].{
	## Run the Roclet command line of this process and return its exit code.
	##
	## The argument is a tar archive of the website. The server uses it only when
	## there are no website files next to the executable.
	run! : List(U8) => I32
}
